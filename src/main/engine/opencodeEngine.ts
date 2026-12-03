// Runs one headless `opencode serve` per AgentBase session and keeps an authoritative chat
// state from its SSE event stream. The renderer never talks to OpenCode directly.
import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:net';
import type { ChatAgentOption, ChatEvent, ChatModelOption, ChatModelRef, ChatState } from '@shared/types';
import type { LaunchSpec } from '../adapters/types';
import { logger } from '../log/logger';
import { buildEnv } from '../pty/ptyManager';
import { run } from '../util/exec';
import {
  applyDelta,
  applyMessage,
  applyPart,
  errorText,
  toMessageInfo,
  toMessages,
  toPart,
  toPermission,
  toQuestion,
  toRetry,
  type RetryStatus,
} from './translate';
import { firstActionMs, isMalformedToolCall } from './modelSpeed';

const log = logger('engine');

/** A prompt the server has not started answering within this long is treated as stuck. */
const STALL_MS = 10_000;
type Obj = Record<string, unknown>;

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

export class OpenCodeEngine extends EventEmitter<{
  event: [ChatEvent];
  status: ['working' | 'idle' | 'waiting'];
  exit: [code: number];
  turnDone: [];
  textDone: [text: string];
  tool: [name: string, input: Record<string, unknown> | undefined, title: string | undefined];
  speed: [providerId: string, modelId: string, ms: number];
  toolResult: [providerId: string, modelId: string, malformed: boolean];
  assistantDone: [
    info: { providerId?: string; modelId?: string; input: number; output: number; latencyMs: number; error?: string },
  ];
}> {
  private proc: ChildProcess | null = null;
  private base = '';
  private abort = new AbortController();
  ocSession: string | null = null;
  readonly state: ChatState;
  private seenDone = new Set<string>();
  private seenTools = new Set<string>();
  private stopped = false;
  private pending: {
    text: string;
    model: ChatModelRef | null;
    agent: string | null;
    at: number;
    alive: boolean;
    recovered: boolean;
  } | null = null;
  private watchdog: ReturnType<typeof setTimeout> | undefined;
  private lastStopAt = 0;
  private recovering = false;
  /** The server base URL the event stream is currently connected to. */
  private streamBase = '';

  constructor(
    readonly sessionId: string,
    private spec: LaunchSpec,
    private port: number,
  ) {
    super();
    this.state = {
      sessionId,
      ready: false,
      busy: false,
      retry: null,
      messages: [],
      permissions: [],
      questions: [],
      error: null,
      model: null,
      agent: null,
    };
  }

  private async api<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await fetch(this.base + path, {
      ...init,
      headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
      signal: init.signal ?? AbortSignal.timeout(30_000),
    });
    if (!res.ok)
      throw new Error(
        `OpenCode ${init.method ?? 'GET'} ${path} failed: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`,
      );
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  private emitEvent(e: ChatEvent): void {
    this.emit('event', e);
  }

  private publishStatus(): void {
    this.emit(
      'status',
      this.state.permissions.length || this.state.questions.length ? 'waiting' : this.state.busy ? 'working' : 'idle',
    );
  }

  /** Spawns `opencode serve` on this.port and waits until it answers. */
  private async spawnServer(): Promise<void> {
    this.base = `http://127.0.0.1:${this.port}`;
    const proc = spawn(this.spec.file, this.spec.args, {
      cwd: this.spec.cwd,
      env: buildEnv(this.spec.env),
      windowsHide: true,
      windowsVerbatimArguments: !!this.spec.verbatim,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.proc = proc;
    let stderr = '';
    proc.stderr?.on('data', (d) => (stderr = (stderr + String(d)).slice(-4000)));
    proc.stdout?.on('data', () => undefined);
    proc.on('exit', (code) => {
      log.info('opencode server exited', { session: this.sessionId, code });
      if (proc !== this.proc) return; // an old server replaced by recover()
      if (!this.stopped && code !== 0) {
        this.state.error =
          `OpenCode stopped unexpectedly (exit ${code}). ${stderr.split('\n').filter(Boolean).slice(-2).join(' ')}`.trim();
        this.emitEvent({ type: 'error', message: this.state.error });
      }
      this.emit('exit', code ?? 0);
    });

    const deadline = Date.now() + 45_000;
    for (;;) {
      if (proc.exitCode !== null) throw new Error(`OpenCode server failed to start: ${stderr.slice(-400)}`);
      try {
        await this.api('/global/health', { signal: AbortSignal.timeout(1500) });
        break;
      } catch {
        if (Date.now() > deadline) throw new Error('OpenCode server did not start within 45 s');
        await new Promise((r) => setTimeout(r, 250));
      }
    }
  }

  private async killProc(p: ChildProcess | null): Promise<void> {
    if (!p || p.exitCode !== null || !p.pid) return;
    if (process.platform === 'win32') await run('taskkill', ['/pid', String(p.pid), '/T', '/F'], { timeoutMs: 10_000 });
    else {
      try {
        process.kill(-p.pid, 'SIGTERM');
      } catch {
        p.kill('SIGTERM');
      }
    }
  }

  async start(resumeOcSession: string | null): Promise<void> {
    await this.spawnServer();
    void this.subscribe();

    if (resumeOcSession) {
      try {
        await this.api(`/session/${resumeOcSession}`);
        this.ocSession = resumeOcSession;
      } catch {
        this.ocSession = null; // deleted or another project: start fresh
      }
    }
    if (!this.ocSession) {
      const ses = await this.api<{ id: string }>('/session', {
        method: 'POST',
        body: JSON.stringify({ title: 'AgentBase session' }),
      });
      this.ocSession = ses.id;
    }
    await this.reloadHistory();
    this.state.ready = true;
    this.emitEvent({ type: 'snapshot', state: this.snapshot() });
    this.publishStatus();
  }

  async reloadHistory(): Promise<void> {
    const list = await this.api<{ info: Obj; parts: Obj[] }[]>(`/session/${this.ocSession}/message`);
    this.state.messages = toMessages(list);
    for (const m of this.state.messages) if (m.completedAt) this.seenDone.add(m.id);
    const pending = await this.api<Obj[]>('/permission').catch(() => []);
    this.state.permissions = pending
      .filter((p) => p.sessionID === this.ocSession)
      .map(toPermission)
      .filter((p) => !!p) as ChatState['permissions'];
    const status = await this.api<Record<string, { type: string }>>('/session/status').catch(
      () => ({}) as Record<string, { type: string }>,
    );
    this.state.busy = status[this.ocSession!]?.type === 'busy';
  }

  snapshot(): ChatState {
    return JSON.parse(JSON.stringify(this.state)) as ChatState;
  }

  private async subscribe(): Promise<void> {
    while (!this.stopped) {
      try {
        const base = this.base;
        const res = await fetch(base + '/event', { signal: this.abort.signal });
        if (!res.body) throw new Error('no event stream');
        this.streamBase = base;
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i: number;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const chunk = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const line = chunk.split('\n').find((l) => l.startsWith('data:'));
            if (!line) continue;
            try {
              this.onEvent(JSON.parse(line.slice(5)) as { type: string; properties: Obj });
            } catch (err) {
              log.debug('bad event', { err: (err as Error).message });
            }
          }
        }
      } catch {
        if (this.stopped) return;
      }
      this.streamBase = '';
      await new Promise((r) => setTimeout(r, this.recovering ? 100 : 1000)); // reconnect
    }
  }

  private onEvent(e: { type: string; properties: Obj }): void {
    const p = e.properties ?? {};
    const sid =
      (p.sessionID as string) ??
      ((p.info as Obj | undefined)?.sessionID as string) ??
      ((p.part as Obj | undefined)?.sessionID as string);
    if (sid && this.ocSession && sid !== this.ocSession) return;
    switch (e.type) {
      case 'message.updated': {
        const info = toMessageInfo(p.info as Obj);
        if (!info) return;
        applyMessage(this.state.messages, info);
        this.emitEvent({ type: 'message', message: info });
        if (info.role === 'assistant') {
          this.noteAlive(info.createdAt);
          const pend = this.pending;
          if (pend && info.completedAt && info.createdAt >= pend.at - 1000) {
            const parts = this.state.messages.find((m) => m.id === info.id)?.parts.length ?? 0;
            // Aborted instantly with nothing done, and not by the user: the server is wedged.
            const wedged =
              info.error === 'Stopped.' &&
              parts === 0 &&
              info.completedAt - info.createdAt < 1500 &&
              Date.now() - this.lastStopAt > 5000;
            if (wedged) {
              void this.recover('prompt aborted instantly');
              return;
            }
            if (!info.error || info.error !== 'Stopped.') this.pending = null;
          }
        }
        if (info.role === 'assistant' && info.completedAt && !this.seenDone.has(info.id)) {
          this.seenDone.add(info.id);
          const full = this.state.messages.find((m) => m.id === info.id);
          let ms = full ? firstActionMs(full) : null;
          // A reply stopped after hanging without doing anything counts as that slow.
          const idle = !full?.parts.some((x) => x.type === 'text' || x.type === 'tool');
          if (ms === null && info.error === 'Stopped.' && idle && info.completedAt - info.createdAt > 30_000)
            ms = info.completedAt - info.createdAt;
          if (ms !== null && info.providerId && info.modelId) this.emit('speed', info.providerId, info.modelId, ms);
          this.emit('assistantDone', {
            providerId: info.providerId,
            modelId: info.modelId,
            input: info.tokens?.input ?? 0,
            output: info.tokens?.output ?? 0,
            latencyMs: info.completedAt - info.createdAt,
            error: info.error,
          });
        }
        if (info.error && info.error !== 'Stopped.') {
          this.state.error = info.error;
          this.emitEvent({ type: 'error', message: info.error });
        }
        return;
      }
      case 'message.part.updated': {
        const part = toPart(p.part as Obj);
        if (!part) return;
        applyPart(this.state.messages, part);
        this.emitEvent({ type: 'part', part });
        if (part.type === 'text' && part.endedAt && part.text) this.emit('textDone', part.text);
        if (part.type === 'tool' && part.tool?.status === 'running')
          this.emit('tool', part.tool.name, part.tool.input, part.tool.title);
        if (
          part.type === 'tool' &&
          (part.tool?.status === 'completed' || part.tool?.status === 'error') &&
          !this.seenTools.has(part.id)
        ) {
          this.seenTools.add(part.id);
          const owner = this.state.messages.find((m) => m.id === part.messageId);
          if (owner?.providerId && owner.modelId)
            this.emit('toolResult', owner.providerId, owner.modelId, isMalformedToolCall(part));
        }
        return;
      }
      case 'message.part.delta': {
        const { messageID, partID, field, delta } = p as {
          messageID: string;
          partID: string;
          field: string;
          delta: string;
        };
        applyDelta(this.state.messages, messageID, partID, field, delta);
        this.emitEvent({ type: 'delta', messageId: messageID, partId: partID, field, delta });
        return;
      }
      case 'session.status': {
        const st = (p.status ?? {}) as RetryStatus;
        const busy = st.type === 'busy' || st.type === 'retry';
        const retry = st.type === 'retry' ? toRetry(st) : null;
        const wasBusy = this.state.busy;
        this.state.busy = busy;
        this.state.retry = retry;
        if (busy) {
          this.state.error = null;
          this.emitEvent({ type: 'error', message: null });
        }
        this.emitEvent({ type: 'busy', busy, retry });
        this.publishStatus();
        if (wasBusy && !busy) this.emit('turnDone');
        return;
      }
      case 'session.idle':
        if (this.state.busy) {
          this.state.busy = false;
          this.emitEvent({ type: 'busy', busy: false, retry: null });
          this.publishStatus();
          this.emit('turnDone');
        }
        return;
      case 'session.error': {
        const msg = errorText(p.error) ?? 'The agent reported an error.';
        if (msg === 'Stopped.') return;
        this.state.error = msg;
        this.emitEvent({ type: 'error', message: msg });
        return;
      }
      case 'permission.asked': {
        const perm = toPermission(p);
        if (!perm) return;
        this.state.permissions = [...this.state.permissions.filter((x) => x.id !== perm.id), perm];
        this.emitEvent({ type: 'permissions', permissions: this.state.permissions });
        this.publishStatus();
        return;
      }
      case 'permission.replied': {
        const id = (p.requestID as string) ?? (p.permissionID as string) ?? (p.id as string);
        this.state.permissions = this.state.permissions.filter((x) => x.id !== id);
        this.emitEvent({ type: 'permissions', permissions: this.state.permissions });
        this.publishStatus();
        return;
      }
      case 'question.asked': {
        const q = toQuestion(p);
        if (!q) return;
        this.state.questions = [...this.state.questions.filter((x) => x.id !== q.id), q];
        this.emitEvent({ type: 'questions', questions: this.state.questions });
        this.publishStatus();
        return;
      }
      case 'question.replied':
      case 'question.rejected': {
        const id = (p.requestID as string) ?? (p.id as string);
        this.state.questions = this.state.questions.filter((x) => x.id !== id);
        this.emitEvent({ type: 'questions', questions: this.state.questions });
        this.publishStatus();
        return;
      }
      default:
        return;
    }
  }

  setSelection(model: ChatModelRef | null, agent: string | null): void {
    this.state.model = model;
    this.state.agent = agent;
    this.emitEvent({ type: 'selection', model, agent });
  }

  async send(
    text: string,
    opts: { model?: ChatModelRef | null; agent?: string | null } = {},
    recovered = false,
  ): Promise<void> {
    if (!this.ocSession) throw new Error('The agent is still starting');
    if (this.recovering) throw new Error('The agent is restarting, try again in a moment');
    const model = opts.model ?? this.state.model;
    const agent = opts.agent ?? this.state.agent;
    this.state.error = null;
    this.emitEvent({ type: 'error', message: null });
    const pending = { text, model, agent, at: Date.now(), alive: false, recovered };
    this.pending = pending;
    await this.api(`/session/${this.ocSession}/prompt_async`, {
      method: 'POST',
      body: JSON.stringify({
        ...(model ? { model } : {}),
        ...(agent ? { agent } : {}),
        parts: [{ type: 'text', text }],
      }),
    });
    // OpenCode can wedge (e.g. after a stop early in a fresh server's first turn) and then
    // silently ignore every prompt. If the turn never starts, restart the server and resend.
    clearTimeout(this.watchdog);
    this.watchdog = setTimeout(() => {
      if (this.pending === pending && !pending.alive) void this.recover('no response');
    }, STALL_MS);
  }

  async stopTurn(): Promise<void> {
    this.lastStopAt = Date.now();
    this.pending = null;
    clearTimeout(this.watchdog);
    if (this.ocSession) await this.api(`/session/${this.ocSession}/abort`, { method: 'POST' });
  }

  /** Marks the pending prompt as answered (the server is processing it). */
  private noteAlive(createdAt?: number): void {
    const p = this.pending;
    if (p && !p.alive && (createdAt === undefined || createdAt >= p.at - 1000)) {
      p.alive = true;
      clearTimeout(this.watchdog);
    }
  }

  /**
   * Restart a wedged OpenCode server on the same conversation and resend the last prompt
   * once. The conversation is stored by OpenCode, so nothing is lost.
   */
  private async recover(reason: string): Promise<void> {
    const p = this.pending;
    if (this.recovering || this.stopped || !p) return;
    if (p.recovered) {
      this.pending = null;
      this.state.error =
        'OpenCode is not responding. Restart the session from its menu, or pick another model and try again.';
      this.emitEvent({ type: 'error', message: this.state.error });
      return;
    }
    log.warn('restarting a stuck opencode server', { session: this.sessionId, reason });
    this.recovering = true;
    clearTimeout(this.watchdog);
    this.state.busy = true;
    this.state.retry = { attempt: 1, message: 'Restarting the agent' };
    this.emitEvent({ type: 'busy', busy: true, retry: this.state.retry });
    this.publishStatus();
    try {
      const old = this.proc;
      this.proc = null;
      await this.killProc(old);
      const port = await freePort();
      // The launch spec carries the port either as its own argument or, for a Windows
      // .cmd shim, inside one verbatim cmd.exe command string.
      const oldPort = String(this.port);
      const args = this.spec.args.map((a, i, all) =>
        all[i - 1] === '--port' && a === oldPort ? String(port) : a.split(`--port ${oldPort}`).join(`--port ${port}`),
      );
      this.spec = { ...this.spec, args };
      this.port = port;
      await this.spawnServer();
      for (let i = 0; i < 100 && this.streamBase !== this.base; i++) await new Promise((r) => setTimeout(r, 100));
      await this.reloadHistory();
      // Hide the turns the stuck server swallowed: the prompt is resent below.
      const swallowed = new Set<string>();
      for (const m of this.state.messages) {
        if (m.createdAt < p.at - 1000) continue;
        if (m.role === 'user' || (m.error === 'Stopped.' && m.parts.length === 0)) swallowed.add(m.id);
      }
      this.state.messages = this.state.messages.filter((m) => !swallowed.has(m.id));
      this.state.retry = null;
      this.emitEvent({ type: 'snapshot', state: this.snapshot() });
      this.recovering = false;
      await this.send(p.text, { model: p.model, agent: p.agent }, true);
    } catch (err) {
      this.recovering = false;
      this.pending = null;
      this.state.busy = false;
      this.state.retry = null;
      this.state.error = `Could not restart OpenCode: ${(err as Error).message}`;
      this.emitEvent({ type: 'busy', busy: false, retry: null });
      this.emitEvent({ type: 'error', message: this.state.error });
      this.publishStatus();
    }
  }

  async replyPermission(id: string, reply: 'once' | 'always' | 'reject'): Promise<void> {
    await this.api(`/permission/${id}/reply`, { method: 'POST', body: JSON.stringify({ reply }) });
    this.state.permissions = this.state.permissions.filter((x) => x.id !== id);
    this.emitEvent({ type: 'permissions', permissions: this.state.permissions });
    this.publishStatus();
  }

  async replyQuestion(id: string, answers: string[][] | null): Promise<void> {
    if (answers) await this.api(`/question/${id}/reply`, { method: 'POST', body: JSON.stringify({ answers }) });
    else await this.api(`/question/${id}/reject`, { method: 'POST' });
    this.state.questions = this.state.questions.filter((x) => x.id !== id);
    this.emitEvent({ type: 'questions', questions: this.state.questions });
    this.publishStatus();
  }

  async newChat(): Promise<string> {
    const ses = await this.api<{ id: string }>('/session', {
      method: 'POST',
      body: JSON.stringify({ title: 'AgentBase session' }),
    });
    this.ocSession = ses.id;
    this.state.messages = [];
    this.state.permissions = [];
    this.state.questions = [];
    this.state.error = null;
    this.state.busy = false;
    this.emitEvent({ type: 'snapshot', state: this.snapshot() });
    this.publishStatus();
    return ses.id;
  }

  async models(): Promise<{ models: ChatModelOption[]; defaults: Record<string, string> }> {
    const r = await this.api<{ all: Obj[]; connected: string[]; default: Record<string, string> }>('/provider');
    const out: ChatModelOption[] = [];
    for (const prov of r.all.filter((p) => r.connected.includes(p.id as string))) {
      for (const m of Object.values((prov.models ?? {}) as Record<string, Obj>)) {
        const cost = (m.cost ?? {}) as { input?: number; output?: number };
        const caps = (m.capabilities ?? {}) as { reasoning?: boolean };
        if ((m.status as string) === 'deprecated') continue;
        out.push({
          providerId: prov.id as string,
          providerName: (prov.name as string) ?? (prov.id as string),
          id: m.id as string,
          name: (m.name as string) ?? (m.id as string),
          free: cost.input === 0 && cost.output === 0,
          reasoning: !!caps.reasoning,
        });
      }
    }
    return { models: out, defaults: r.default };
  }

  /**
   * Times each model on a one-line prompt in throwaway sessions (deleted afterwards), so the
   * picker can show real speeds. Runs a few at a time; a model that fails or takes longer
   * than the limit is reported as null.
   */
  async measureSpeed(
    models: ChatModelRef[],
    onResult: (
      m: ChatModelRef,
      r: { ms: number | null; tool: 'ok' | 'malformed' | 'none'; timedOut?: boolean; limited?: boolean },
    ) => void,
    limitMs = 60_000,
  ): Promise<void> {
    const queue = [...models];
    let limited = false;
    const one = async (m: ChatModelRef): Promise<void> => {
      if (limited) return onResult(m, { ms: null, tool: 'none', limited: true });
      let sid: string | null = null;
      try {
        const ses = await this.api<{ id: string }>('/session', {
          method: 'POST',
          body: JSON.stringify({ title: 'AgentBase speed test' }),
        });
        sid = ses.id;
        await this.api(`/session/${sid}/prompt_async`, {
          method: 'POST',
          body: JSON.stringify({
            model: m,
            agent: 'plan',
            parts: [
              {
                type: 'text',
                text: 'Use the glob tool once with the pattern "*" to list files here, then reply with just the word OK.',
              },
            ],
          }),
        });
        const deadline = Date.now() + limitMs;
        while (Date.now() < deadline && !this.stopped) {
          await new Promise((r) => setTimeout(r, 700));
          const st = await this.api<Record<string, RetryStatus>>('/session/status').catch(
            () => ({}) as Record<string, RetryStatus>,
          );
          // A usage limit is not slowness: stop measuring and record nothing.
          const rs = st[sid];
          if (rs?.type === 'retry' && toRetry(rs).limit) {
            limited = true;
            onResult(m, { ms: null, tool: 'none', limited: true });
            return;
          }
          const list = toMessages(await this.api<{ info: Obj; parts: Obj[] }[]>(`/session/${sid}/message`));
          const replies = list.filter((x) => x.role === 'assistant');
          const done = replies.length > 0 && replies.every((x) => x.completedAt) && st[sid]?.type !== 'busy';
          // Finished, or already made its tool call and is just finishing up.
          const tools = replies.flatMap((x) => x.parts).filter((p) => p.type === 'tool');
          const settled = tools.some((p) => p.tool?.status === 'completed' || p.tool?.status === 'error');
          if (done || (settled && replies[0]?.completedAt)) {
            const first = replies.find((x) => x.completedAt);
            onResult(m, {
              ms: first ? firstActionMs(first) : null,
              tool: tools.some(isMalformedToolCall)
                ? 'malformed'
                : tools.some((p) => p.tool?.status === 'completed')
                  ? 'ok'
                  : 'none',
            });
            return;
          }
        }
        onResult(m, { ms: null, tool: 'none', timedOut: true });
      } catch {
        onResult(m, { ms: null, tool: 'none' });
      } finally {
        if (sid) {
          await this.api(`/session/${sid}/abort`, { method: 'POST' }).catch(() => undefined);
          await this.api(`/session/${sid}`, { method: 'DELETE' }).catch(() => undefined);
        }
      }
    };
    const worker = async (): Promise<void> => {
      for (let m = queue.shift(); m; m = queue.shift()) await one(m);
    };
    await Promise.all([worker(), worker(), worker()]);
  }

  async agents(): Promise<ChatAgentOption[]> {
    const list = await this.api<Obj[]>('/agent');
    return list
      .filter((a) => a.mode !== 'subagent' && !a.hidden)
      .map((a) => ({
        name: a.name as string,
        description: (a.description as string) ?? '',
        color: a.color as string | undefined,
      }));
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.watchdog);
    this.abort.abort();
    await this.killProc(this.proc);
  }
}
