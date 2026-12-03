// Local OpenAI-compatible gateway. Listens on 127.0.0.1 with a random port. Each agent session
// gets its own token; the real provider keys never leave this process.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { forward, type AttemptRecord } from './forward';
import type { Target } from './planner';

export interface SessionAuth {
  sessionId: string;
  workspaceId: string;
}

export interface GatewayHooks {
  /** Ordered targets for this request (fallback chain + routing + policy). */
  planFor: (auth: SessionAuth, body: Record<string, unknown>) => { targets: Target[]; skipped: string[] };
  listModels: (auth: SessionAuth) => string[];
  /** Non-model endpoints under /agentbase/* (agent-team tools), authenticated per session. */
  extraRoute?: (
    auth: SessionAuth,
    path: string,
    body: Record<string, unknown>,
  ) => Promise<{ status: number; body: unknown }>;
  shouldSkip?: (t: Target) => string | null;
  onAttemptStart?: (auth: SessionAuth, t: Target) => void;
  onAttempt?: (auth: SessionAuth, a: AttemptRecord) => void;
  onFallback?: (auth: SessionAuth, from: Target, to: Target, reason: string) => void;
  onInflight?: (auth: SessionAuth, delta: 1 | -1) => void;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

const MAX_BODY = 32 * 1024 * 1024;

export class Gateway {
  private server: Server | null = null;
  private tokens = new Map<string, SessionAuth>();
  port = 0;

  constructor(private hooks: GatewayHooks) {}

  get baseURL(): string {
    return `http://127.0.0.1:${this.port}/v1`;
  }

  async start(port = 0): Promise<void> {
    if (this.server) return;
    this.server = createServer((req, res) => void this.handle(req, res));
    this.server.keepAliveTimeout = 65_000;
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(port, '127.0.0.1', () => resolve());
    });
    this.port = (this.server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    const s = this.server;
    this.server = null;
    this.tokens.clear();
    if (s) await new Promise<void>((r) => s.close(() => r()));
  }

  setExtraRoute(fn: GatewayHooks['extraRoute']): void {
    this.hooks.extraRoute = fn;
  }

  /** Existing token for a session, if one was issued. */
  tokenFor(sessionId: string): string | null {
    for (const [t, a] of this.tokens) if (a.sessionId === sessionId) return t;
    return null;
  }

  issueToken(auth: SessionAuth): string {
    for (const [t, a] of this.tokens) if (a.sessionId === auth.sessionId) this.tokens.delete(t);
    const token = `agentbase_${randomBytes(24).toString('base64url')}`;
    this.tokens.set(token, auth);
    return token;
  }

  revoke(sessionId: string): void {
    for (const [t, a] of this.tokens) if (a.sessionId === sessionId) this.tokens.delete(t);
  }

  private auth(req: IncomingMessage): SessionAuth | null {
    const h = req.headers.authorization ?? '';
    const m = /^Bearer\s+(\S+)$/i.exec(h);
    if (!m) return null;
    const given = Buffer.from(m[1]!);
    for (const [t, a] of this.tokens) {
      const b = Buffer.from(t);
      if (b.length === given.length && timingSafeEqual(b, given)) return a;
    }
    return null;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    // DNS-rebinding / browser protection: only our own loopback host, never a web origin.
    const host = req.headers.host ?? '';
    if (host !== `127.0.0.1:${this.port}` && host !== `localhost:${this.port}`)
      return json(403, { error: { message: 'Bad host' } });
    if (req.headers.origin) return json(403, { error: { message: 'Browser requests are not allowed' } });

    const auth = this.auth(req);
    if (!auth) return json(401, { error: { message: 'Invalid or missing gateway token' } });

    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname.replace(/\/+$/, '');

    if (req.method === 'GET' && path === '/v1/models') {
      return json(200, {
        object: 'list',
        data: this.hooks.listModels(auth).map((id) => ({ id, object: 'model', owned_by: 'agentbase' })),
      });
    }

    const allowed = ['/v1/chat/completions', '/v1/completions', '/v1/embeddings'];
    const extra = req.method === 'POST' && path.startsWith('/agentbase/') && this.hooks.extraRoute;
    if (!extra && (req.method !== 'POST' || !allowed.includes(path)))
      return json(404, { error: { message: `Unsupported endpoint ${req.method} ${path}` } });

    let raw = '';
    let size = 0;
    try {
      for await (const chunk of req) {
        size += (chunk as Buffer).length;
        if (size > MAX_BODY) return json(413, { error: { message: 'Request too large' } });
        raw += chunk;
      }
    } catch {
      return;
    }
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(raw) as Record<string, unknown>;
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    } catch {
      return json(400, { error: { message: 'Body must be a JSON object' } });
    }

    if (extra && this.hooks.extraRoute) {
      try {
        const r = await this.hooks.extraRoute(auth, path, body);
        return json(r.status, r.body);
      } catch (err) {
        return json(400, { error: { message: (err as Error).message } });
      }
    }

    const { targets, skipped } = this.hooks.planFor(auth, body);
    if (!targets.length) {
      return json(503, {
        error: {
          message: `No usable model for this workspace.${skipped.length ? ' Skipped: ' + skipped.join('; ') : ' Configure a fallback chain in AgentBase.'}`,
        },
      });
    }

    this.hooks.onInflight?.(auth, 1);
    try {
      await forward({
        path: path.slice(3), // strip "/v1"
        body,
        targets,
        res,
        req,
        fetchImpl: this.hooks.fetchImpl,
        sleep: this.hooks.sleep,
        shouldSkip: this.hooks.shouldSkip,
        onAttemptStart: (t) => this.hooks.onAttemptStart?.(auth, t),
        onAttempt: (a) => this.hooks.onAttempt?.(auth, a),
        onFallback: (f, t, r) => this.hooks.onFallback?.(auth, f, t, r),
      });
    } finally {
      this.hooks.onInflight?.(auth, -1);
    }
  }
}
