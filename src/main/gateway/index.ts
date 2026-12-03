// Gateway service: wires the HTTP proxy to provider profiles, secrets, workspace policy,
// meters, usage recording and session status.
import { safeStorage } from 'electron';
import type { GatewayStatus, ProviderMeter } from '@shared/types';
import { getDb } from '../db/connection';
import { Repos } from '../db/repos';
import { emit } from '../ipc/router';
import { logger } from '../log/logger';
import { Providers } from '../providers/profiles';
import { getApiKey, setCipher } from '../providers/secrets';
import { addLaunchContributor } from '../services/sessions';
import { registerService } from '../services/lifecycle';
import { statusTracker } from '../status/tracker';
import { Meters } from './meters';
import { tokensToday } from '../usage/usage';
import { AUTO_MODEL, explicitModelId, pickRoute, plan, type TargetProfile } from './planner';
import { Gateway } from './server';
import { ptys } from '../pty/ptyManager';

const log = logger('gateway');
export const meters = new Meters();
const inflightBySession = new Map<string, number>();

const providers = () => new Providers(getDb());
const repos = () => new Repos(getDb());

export function keySafeFor(baseURL: string): boolean {
  try {
    const u = new URL(baseURL);
    return u.protocol === 'https:' || ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
  } catch {
    return false;
  }
}

function toTarget(p: ReturnType<Providers['list']>[number]): TargetProfile {
  return {
    id: p.id,
    label: p.label,
    baseURL: p.baseURL,
    privacyClass: p.privacyClass,
    rateLimitHints: p.rateLimitHints,
    injectUsage: p.injectUsage,
  };
}

export const gateway = new Gateway({
  planFor: (auth, body) => {
    const r = repos();
    const ws = r.getWorkspace(auth.workspaceId);
    const project = ws && r.getProject(ws.projectId);
    if (!ws || !project) return { targets: [], skipped: ['workspace not found'] };
    const pv = providers();
    const profiles = new Map(pv.list().map((p) => [p.id, toTarget(p)]));
    const routed = ws.routingEnabled ? pickRoute(pv.rules(ws.id), body) : null;
    const result = plan({
      chain: pv.chain(ws.id),
      profiles,
      keys: (id) => {
        try {
          const prof = profiles.get(id);
          // Never send a key in clear text over the network (plain http is fine for loopback only).
          if (prof && !keySafeFor(prof.baseURL)) return null;
          return getApiKey(getDb(), id);
        } catch (err) {
          log.warn('could not decrypt key', { provider: id, err: (err as Error).message });
          return null;
        }
      },
      providerMode: ws.providerMode,
      blockFreeCloud: project.blockFreeCloud,
      requestedModel: typeof body.model === 'string' ? body.model : undefined,
      routed,
    });
    return {
      targets: result.targets,
      skipped: result.skipped.map((s) => `${s.entry.providerId}/${s.entry.modelId}: ${s.reason}`),
    };
  },
  listModels: (auth) => [AUTO_MODEL, ...providers().chain(auth.workspaceId).map(explicitModelId)],
  shouldSkip: (t) => {
    const cap = t.profile.rateLimitHints.tokensPerDay;
    if (cap && tokensToday(getDb(), t.profile.id) >= cap)
      return `${t.profile.label} reached its daily token budget (${cap})`;
    const hit = meters.wouldExceed(t.profile.id, t.profile.rateLimitHints);
    return hit
      ? `${t.profile.label} reached its configured ${hit === 'rpm' ? 'requests/minute' : 'requests/day'} limit`
      : null;
  },
  onAttemptStart: (_auth, t) => meters.begin(t.profile.id),
  onAttempt: (auth, a) => {
    meters.end(a.target.profile.id, a.status);
    getDb()
      .prepare(
        `INSERT INTO usage_events (ts, session_id, workspace_id, provider_id, model_id, status_code, latency_ms, prompt_tokens, completion_tokens, error, was_fallback, streamed, rule_name)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        Date.now(),
        auth.sessionId,
        auth.workspaceId,
        a.target.profile.id,
        a.target.modelId,
        a.status,
        a.latencyMs,
        a.usage.promptTokens,
        a.usage.completionTokens,
        a.error ? a.error.slice(0, 500) : null,
        a.wasFallback ? 1 : 0,
        a.streamed ? 1 : 0,
        a.target.ruleName ?? null,
      );
    if (meters.nearLimit(a.target.profile.id, a.target.profile.rateLimitHints)) {
      emit('gateway:notice', {
        kind: 'warn',
        text: `${a.target.profile.label} is close to its configured rate limit.`,
      });
    }
    scheduleMeters();
  },
  onFallback: (auth, from, to, reason) => {
    log.warn('fallback', {
      session: auth.sessionId,
      from: `${from.profile.id}/${from.modelId}`,
      to: `${to.profile.id}/${to.modelId}`,
      reason,
    });
    const s = repos().getSession(auth.sessionId);
    emit('gateway:notice', {
      kind: 'warn',
      text: `${s?.name ?? 'Session'}: ${from.profile.label} / ${from.modelId} failed (${reason}). Switched to ${to.profile.label} / ${to.modelId}.`,
    });
  },
  onInflight: (auth, delta) => {
    const n = Math.max(0, (inflightBySession.get(auth.sessionId) ?? 0) + delta);
    inflightBySession.set(auth.sessionId, n);
    statusTracker.setInflight(auth.sessionId, n);
    scheduleMeters();
  },
});

let meterTimer: NodeJS.Timeout | null = null;
function scheduleMeters(): void {
  if (meterTimer) return;
  meterTimer = setTimeout(() => {
    meterTimer = null;
    emit('gateway:status', gatewayStatus());
  }, 250);
}

export function gatewayStatus(): GatewayStatus {
  const list: ProviderMeter[] = providers()
    .list()
    .map((p) => {
      const s = meters.snapshot(p.id);
      return {
        providerId: p.id,
        label: p.label,
        rpm: s.rpm,
        rpd: s.rpd,
        rpmLimit: p.rateLimitHints.rpm ?? null,
        rpdLimit: p.rateLimitHints.rpd ?? null,
        errors429Today: s.e429,
        inflight: s.inflight,
      };
    });
  return { running: gateway.port > 0, port: gateway.port || null, meters: list };
}

function seedMeters(): void {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  const rows = getDb()
    .prepare(
      'SELECT provider_id, COUNT(*) AS n, SUM(CASE WHEN status_code = 429 THEN 1 ELSE 0 END) AS e FROM usage_events WHERE ts >= ? GROUP BY provider_id',
    )
    .all(d.getTime()) as { provider_id: string; n: number; e: number }[];
  for (const r of rows) meters.seed(r.provider_id, r.n, r.e);
}

registerService({
  name: 'gateway',
  start: async () => {
    // Keyring-less Linux (CI only): plain-text key derivation is an explicit, env-gated opt-in.
    if (process.platform === 'linux' && process.env.AGENTBASE_ALLOW_WEAK_KEYSTORE === '1') {
      safeStorage.setUsePlainTextEncryption(true);
    }
    setCipher(safeStorage);
    providers().seedBuiltins();
    seedMeters();
    await gateway.start();
    log.info(`listening on 127.0.0.1:${gateway.port}`);
  },
  stop: () => gateway.stop(),
});

// Point gateway-aware agents at the proxy when the workspace uses gateway mode.
addLaunchContributor((ctx) => {
  if (ctx.workspace.modelMode !== 'gateway') return;
  const chain = providers().chain(ctx.workspace.id);
  if (!chain.length)
    throw new Error(
      'This workspace uses the AgentBase gateway but its fallback chain is empty. Add a model in "Models", or switch to Direct mode.',
    );
  const token = gateway.issueToken({ sessionId: ctx.session.id, workspaceId: ctx.workspace.id });
  ctx.gateway = {
    baseURL: gateway.baseURL,
    token,
    providerId: 'agentbase',
    providerName: 'AgentBase gateway',
    defaultModel: AUTO_MODEL,
    models: [AUTO_MODEL, ...chain.map(explicitModelId)],
  };
});

ptys.on('exit', (id) => {
  gateway.revoke(id);
  inflightBySession.delete(id);
});
