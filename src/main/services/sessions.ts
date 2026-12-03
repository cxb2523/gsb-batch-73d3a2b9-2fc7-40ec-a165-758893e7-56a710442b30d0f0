// Session orchestration: builds the launch context (with contributions from gateway, MCP,
// skills and teams), spawns the PTY, tracks lifecycle and persists state.
import { app } from 'electron';
import { EventEmitter } from 'node:events';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Session } from '@shared/types';
import { getAdapter } from '../adapters/registry';
import type { LaunchContext } from '../adapters/types';
import { getDb } from '../db/connection';
import { Repos } from '../db/repos';
import { emit } from '../ipc/router';
import { logger } from '../log/logger';
import { ptys } from '../pty/ptyManager';
import { appendTranscript, beginRun, endRun, readTranscriptTail } from '../pty/transcript';
import { getKv, readSettings, setKv } from './settings';
import { addSample, addToolResult, fastestFree, SPEED_KV, speedKey, type SpeedTable } from '../engine/modelSpeed';
import { statusTracker } from '../status/tracker';
import { applyStatusSettings, forgetStatus, onStatusChange } from '../status/notify';
import { initClaims, onSessionStarted } from '../claims/claims';
import { snapshotBeforeTurn } from '../snapshots/service';
import { flagsDisableApprovals, opencodeApprovalsOff } from '../adapters/approvals';
import { freePort, OpenCodeEngine } from '../engine/opencodeEngine';
import { noteChatText } from '../claims/claims';
import type { ChatModelRef, SessionStatus } from '@shared/types';

const log = logger('sessions');

export type LaunchContributor = (ctx: LaunchContext) => Promise<void> | void;
const contributors: LaunchContributor[] = [];
/** Feature modules (gateway, MCP, skills, teams) add to the launch context through this hook. */
export function addLaunchContributor(fn: LaunchContributor): void {
  contributors.push(fn);
}

const sizes = new Map<string, { cols: number; rows: number }>();
const engines = new Map<string, OpenCodeEngine>();

/** Status changes of every session (terminal or chat), for teams and the quality gate. */
export const sessionEvents = new EventEmitter<{ status: [id: string, status: SessionStatus] }>();

/** The native-chat engine of a session, if it runs in chat mode. */
export function getEngine(id: string): OpenCodeEngine | undefined {
  return engines.get(id);
}

export function isSessionRunning(id: string): boolean {
  return ptys.isRunning(id) || engines.has(id);
}

function setStatus(id: string, status: SessionStatus, exitCode?: number | null): void {
  const rr = repos();
  if (!rr.getSession(id)) return;
  rr.updateSession(id, { status, lastActiveAt: Date.now(), ...(exitCode !== undefined ? { exitCode } : {}) });
  publish(id);
  onStatusChange(id, status);
  sessionEvents.emit('status', id, status);
}

const crlf = (s: string) => s.replace(/\r?\n/g, '\r\n');

function parseModel(m: string | undefined): ChatModelRef | null {
  if (!m) return null;
  const i = m.indexOf('/');
  return i > 0 ? { providerID: m.slice(0, i), modelID: m.slice(i + 1) } : null;
}

async function startChatEngine(id: string, ctx: LaunchContext, adapter: ReturnType<typeof getAdapter>): Promise<void> {
  const port = await freePort();
  const spec = await adapter.serverLaunch!(ctx, port);
  beginRun(id, spec.display);
  lastDisplay.set(id, spec.display);
  const engine = new OpenCodeEngine(id, spec, port);
  engines.set(id, engine);
  engine.on('event', (event) => emit('chat:event', { sessionId: id, event }));
  engine.on('status', (s) => setStatus(id, s));
  engine.on('textDone', (text) => {
    appendTranscript(id, crlf(text) + '\r\n');
    noteChatText(id, text);
  });
  engine.on('tool', (name, input, title) => {
    const target = String(input?.filePath ?? input?.path ?? input?.pattern ?? input?.command ?? title ?? '');
    appendTranscript(id, `• ${name} ${target}\r\n`);
    noteChatText(id, `${name} ${target}`);
  });
  engine.on('assistantDone', (info) => recordChatUsage(id, info));
  engine.on('speed', (providerId, modelId, ms) => recordModelSpeed(providerId, modelId, ms));
  engine.on('toolResult', (providerId, modelId, malformed) => recordToolResult(providerId, modelId, malformed));
  engine.on('exit', (code) => {
    engines.delete(id);
    endRun(id);
    setStatus(id, code === 0 ? 'exited' : 'error', code);
  });
  try {
    await engine.start(ctx.session.resumeRef);
  } catch (err) {
    engines.delete(id);
    await engine.stop();
    throw err;
  }
  repos().updateSession(id, { resumeRef: engine.ocSession });
  // Model: the user's last pick, else the gateway's (gateway mode), else a free OpenCode model.
  const saved = getKv<{ model: ChatModelRef | null; agent: string | null } | null>(getDb(), `chat:${id}`, null);
  let model = saved?.model ?? (ctx.workspace.modelMode === 'gateway' ? parseModel(spec.defaultModel) : null);
  if (!model) {
    const { models, defaults } = await engine
      .models()
      .catch(() => ({ models: [], defaults: {} as Record<string, string> }));
    const free = models.filter((m) => m.free);
    const pick =
      fastestFree(free, getKv<SpeedTable>(getDb(), SPEED_KV, {})) ??
      free.find((m) => m.providerId === 'opencode' && defaults.opencode === m.id) ??
      free.find((m) => m.providerId === 'opencode') ??
      free[0];
    if (pick) model = { providerID: pick.providerId, modelID: pick.id };
  }
  engine.setSelection(model, saved?.agent ?? null);
}

export function recordModelSpeed(providerId: string, modelId: string, ms: number): void {
  const db = getDb();
  setKv(db, SPEED_KV, addSample(getKv<SpeedTable>(db, SPEED_KV, {}), speedKey(providerId, modelId), ms));
}

export function recordToolResult(providerId: string, modelId: string, malformed: boolean): void {
  const db = getDb();
  setKv(db, SPEED_KV, addToolResult(getKv<SpeedTable>(db, SPEED_KV, {}), speedKey(providerId, modelId), malformed));
}

function recordChatUsage(
  id: string,
  info: { providerId?: string; modelId?: string; input: number; output: number; latencyMs: number; error?: string },
): void {
  const r = repos();
  const s = r.getSession(id);
  const ws = s && r.getWorkspace(s.workspaceId);
  if (!s || !ws || ws.modelMode === 'gateway') return; // the gateway already records gateway traffic
  getDb()
    .prepare(
      'INSERT INTO usage_events (ts, session_id, workspace_id, provider_id, model_id, status_code, latency_ms, prompt_tokens, completion_tokens, error, was_fallback, streamed) VALUES (?,?,?,?,?,?,?,?,?,?,0,1)',
    )
    .run(
      Date.now(),
      id,
      ws.id,
      info.providerId ?? 'opencode',
      info.modelId ?? 'default',
      info.error ? 500 : 200,
      info.latencyMs,
      info.input,
      info.output,
      info.error ?? null,
    );
}

/** Send a user/agent message: chat sessions use the API, terminal sessions get typed input. */
export async function sendToSession(id: string, text: string): Promise<void> {
  const engine = engines.get(id);
  if (engine) {
    if (!engine.state.busy) await snapshotBeforeTurn(id);
    appendTranscript(id, `\r\n> ${crlf(text)}\r\n`);
    await engine.send(text);
    return;
  }
  await writeToSession(id, text);
  await new Promise((r) => setTimeout(r, 40));
  await writeToSession(id, '\r');
}
const lastDisplay = new Map<string, string>();

function repos(): Repos {
  return new Repos(getDb());
}

export function sessionDir(id: string): string {
  return join(app.getPath('temp'), 'agentbase-sessions', id);
}

const approvalsOff = new Map<string, string | null>();

/** Add runtime-only fields (paused, approvals indicator) to a stored session. */
export function overlay(s: Session): Session {
  return { ...s, paused: paused.has(s.id), approvalsOff: approvalsOff.get(s.id) ?? null };
}

export function publish(id: string): Session | undefined {
  const s = repos().getSession(id);
  if (!s) return undefined;
  const out = overlay(s);
  emit('session:updated', out);
  return out;
}

export function getLaunchDisplay(id: string): string | undefined {
  return lastDisplay.get(id);
}

export async function startSession(id: string, opts: { resume?: boolean } = {}): Promise<Session> {
  const r = repos();
  const session = r.getSession(id);
  if (!session) throw new Error('Session not found');
  if (isSessionRunning(id)) return session;
  const workspace = r.getWorkspace(session.workspaceId);
  const project = workspace && r.getProject(workspace.projectId);
  if (!workspace || !project) throw new Error('Workspace or project missing');

  const adapter = getAdapter(session.adapterId);
  const ctx: LaunchContext = {
    session,
    project,
    workspace,
    sessionDir: sessionDir(id),
    resume: !!opts.resume,
    gateway: null,
    mcpServers: [],
    skillPermissions: [],
    instructions: [],
    env: {},
  };
  mkdirSync(ctx.sessionDir, { recursive: true });
  for (const c of contributors) await c(ctx);

  r.updateSession(id, { status: 'starting', exitCode: null, lastActiveAt: Date.now() });
  publish(id);
  try {
    if (adapter.ui === 'chat' && adapter.serverLaunch) {
      await startChatEngine(id, ctx, adapter);
      approvalsOff.set(id, opencodeApprovalsOff(ctx.workspace.worktreePath ?? project.path, session.args));
      onSessionStarted(id);
      log.info('chat session started', { id });
      return publish(id)!;
    }
    const spec = await adapter.launch(ctx);
    // Start at the card's real size: full-screen TUIs draw their first screen for it, and an
    // immediate resize afterwards can leave stray text behind (notably through ConPTY).
    const size = sizes.get(id) ?? (await firstSize(id, 1500)) ?? { cols: 100, rows: 30 };
    beginRun(id, spec.display);
    lastDisplay.set(id, spec.display);
    approvalsOff.set(
      id,
      adapter.id === 'opencode'
        ? opencodeApprovalsOff(ctx.workspace.worktreePath ?? project.path, session.args)
        : flagsDisableApprovals(session.args),
    );
    await ptys.spawn(id, { ...spec, ...size });
    statusTracker.onStart(id, adapter.waitingPatterns);
    onSessionStarted(id);
    log.info('session started', { id, display: spec.display });
  } catch (err) {
    endRun(id);
    r.updateSession(id, { status: 'error' });
    publish(id);
    throw err;
  }
  return publish(id)!;
}

const paused = new Set<string>();

export function isPaused(id: string): boolean {
  return paused.has(id);
}

/**
 * Pause a session. POSIX: SIGSTOP the agent's process group (resumable with SIGCONT).
 * Windows has no safe suspend for console process trees, so the agent's current turn is
 * interrupted with Ctrl+C instead (the session keeps running).
 */
export function pauseSession(id: string): { mode: 'suspended' | 'interrupted' } {
  const engine = engines.get(id);
  if (engine) {
    void engine.stopTurn();
    return { mode: 'interrupted' };
  }
  const pid = ptys.pid(id);
  if (!pid) throw new Error('Session is not running');
  if (process.platform === 'win32') {
    ptys.write(id, '\x03');
    return { mode: 'interrupted' };
  }
  try {
    process.kill(-pid, 'SIGSTOP');
  } catch {
    process.kill(pid, 'SIGSTOP');
  }
  paused.add(id);
  publish(id);
  return { mode: 'suspended' };
}

export function resumeSession(id: string): void {
  const pid = ptys.pid(id);
  if (!pid || !paused.has(id)) return;
  try {
    process.kill(-pid, 'SIGCONT');
  } catch {
    process.kill(pid, 'SIGCONT');
  }
  paused.delete(id);
  publish(id);
}

export function stopSession(id: string): void {
  ptys.kill(id);
  void engines.get(id)?.stop();
}

export async function restartSession(id: string): Promise<Session> {
  const engine = engines.get(id);
  if (engine) {
    engines.delete(id);
    engine.removeAllListeners('exit');
    await engine.stop();
    endRun(id);
  }
  if (ptys.isRunning(id)) {
    const exited = new Promise<void>((resolve) => {
      const onExit = (sid: string) => {
        if (sid === id) {
          ptys.off('exit', onExit);
          resolve();
        }
      };
      ptys.on('exit', onExit);
    });
    ptys.kill(id);
    await Promise.race([exited, new Promise((r) => setTimeout(r, 3000))]);
  }
  return startSession(id);
}

export function closeSession(id: string): void {
  ptys.kill(id);
  const engine = engines.get(id);
  if (engine) {
    engines.delete(id);
    engine.removeAllListeners('exit');
    void engine.stop();
  }
  statusTracker.forget(id);
  forgetStatus(id);
  repos().deleteSession(id);
  try {
    rmSync(sessionDir(id), { recursive: true, force: true });
  } catch {
    /* best effort */
  }
  emit('data:changed', { reason: 'session-closed' });
}

const sizeWaiters = new Map<string, (s: { cols: number; rows: number }) => void>();

/** Resolves with the terminal size the card reports first, or null after `ms`. */
function firstSize(id: string, ms: number): Promise<{ cols: number; rows: number } | null> {
  return new Promise((resolve) => {
    const t = setTimeout(() => {
      sizeWaiters.delete(id);
      resolve(null);
    }, ms);
    sizeWaiters.set(id, (s) => {
      clearTimeout(t);
      sizeWaiters.delete(id);
      resolve(s);
    });
  });
}

export function resizeSession(id: string, cols: number, rows: number): void {
  sizes.set(id, { cols, rows });
  sizeWaiters.get(id)?.({ cols, rows });
  ptys.resize(id, cols, rows);
}

const writeQueues = new Map<string, Promise<void>>();

/**
 * Write user input to a session, in order. Pressing Enter at a turn boundary (agent idle,
 * waiting or just started) first takes a checkpoint, so every agent turn can be undone.
 */
export function writeToSession(id: string, data: string): Promise<void> {
  const prev = writeQueues.get(id) ?? Promise.resolve();
  const next = prev.then(async () => {
    if (data.includes('\r') && statusTracker.get(id) && !statusTracker.isAgentBusy(id)) await snapshotBeforeTurn(id);
    ptys.write(id, data);
    statusTracker.onInput(id);
  });
  writeQueues.set(
    id,
    next.catch(() => undefined),
  );
  return next;
}

export function scrollbackFor(id: string): { run: number; end: number; data: string } {
  return ptys.scrollback(id) ?? { run: 0, end: 0, data: readTranscriptTail(id) };
}

/** Sessions that were live when the app last quit, for the "Resume sessions" offer. */
export function getResumable(): string[] {
  return getKv<string[]>(getDb(), 'resumable', []);
}

export function clearResumable(): void {
  setKv(getDb(), 'resumable', []);
}

export function initSessions(): void {
  const r = repos();
  // Anything not exited was running when the app closed: offer resume, mark exited now.
  const live = r.listSessions().filter((s) => s.status !== 'exited');
  if (live.length)
    setKv(
      getDb(),
      'resumable',
      live.map((s) => s.id),
    );
  for (const s of live) r.updateSession(s.id, { status: 'exited' });

  const settings = readSettings(getDb());
  ptys.maxScrollbackChars = settings.scrollback * 200;
  applyStatusSettings(settings);

  initClaims();
  ptys.on('exit', (id) => paused.delete(id));
  ptys.on('data', (id, data) => {
    appendTranscript(id, data);
    statusTracker.onOutput(id, data);
  });
  ptys.on('flush', (id, chunk) => emit('pty:data', { sessionId: id, ...chunk }));
  ptys.on('exit', (id, code) => {
    endRun(id);
    statusTracker.onExit(id, code);
  });

  statusTracker.on('change', (id, status) => {
    const rr = repos();
    if (!rr.getSession(id)) return;
    rr.updateSession(id, { status, lastActiveAt: Date.now() });
    publish(id);
    onStatusChange(id, status);
    sessionEvents.emit('status', id, status);
  });
  statusTracker.on('exit', (id, code) => {
    const rr = repos();
    if (!rr.getSession(id)) return;
    const final = code === 0 ? 'exited' : 'error';
    rr.updateSession(id, { status: final, exitCode: code, lastActiveAt: Date.now() });
    publish(id);
    onStatusChange(id, final);
  });
}

export async function shutdownSessions(): Promise<void> {
  const live = repos()
    .listSessions()
    .filter((s) => isSessionRunning(s.id))
    .map((s) => s.id);
  setKv(getDb(), 'resumable', live);
  await Promise.all([...engines.values()].map((e) => e.stop()));
  await ptys.killAll();
  // killAll triggered exit handlers which marked sessions exited; keep the resumable list.
  setKv(getDb(), 'resumable', live);
}
