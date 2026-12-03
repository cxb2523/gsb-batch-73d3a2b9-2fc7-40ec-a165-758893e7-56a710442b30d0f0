// Pure translation of OpenCode server data (verified against `opencode serve` 1.19.6 OpenAPI)
// into AgentBase's chat model. Unit-tested.
import type { ChatMessage, ChatPart, ChatPermission, ChatQuestion, ChatState } from '@shared/types';

type Obj = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
const num = (v: unknown) => (typeof v === 'number' ? v : undefined);

export function errorText(err: unknown): string | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const e = err as { name?: string; data?: { message?: string; providerID?: string } };
  const msg = e.data?.message ?? e.name ?? 'Unknown error';
  if (e.name === 'MessageAbortedError') return 'Stopped.';
  if (e.name === 'ProviderAuthError')
    return `Authentication failed for ${e.data?.providerID ?? 'the provider'}: ${msg}`;
  return msg;
}

export function toPart(p: Obj): ChatPart | null {
  const id = str(p.id);
  const messageId = str(p.messageID);
  if (!id || !messageId) return null;
  const time = (p.time ?? {}) as Obj;
  const base = { id, messageId, startedAt: num(time.start), endedAt: num(time.end) };
  switch (p.type) {
    case 'text':
      if (p.synthetic || p.ignored) return null;
      return { ...base, type: 'text', text: str(p.text) ?? '' };
    case 'reasoning':
      return { ...base, type: 'reasoning', text: str(p.text) ?? '' };
    case 'tool': {
      const st = (p.state ?? {}) as Obj;
      const stt = (st.time ?? {}) as Obj;
      return {
        id,
        messageId,
        type: 'tool',
        startedAt: num(stt.start),
        endedAt: num(stt.end),
        tool: {
          name: str(p.tool) ?? 'tool',
          callId: str(p.callID) ?? id,
          status: (str(st.status) as 'pending' | 'running' | 'completed' | 'error') ?? 'pending',
          title: str(st.title),
          input: (st.input as Record<string, unknown>) ?? undefined,
          output: str(st.output),
          error: str(st.error),
        },
      };
    }
    case 'file':
      return { ...base, type: 'file', file: { filename: str(p.filename), mime: str(p.mime) ?? '' } };
    case 'patch':
      return { ...base, type: 'patch', files: Array.isArray(p.files) ? (p.files as string[]) : [] };
    case 'step-start':
    case 'step-finish':
      return { ...base, type: p.type };
    default:
      return { ...base, type: 'other' };
  }
}

export function toMessageInfo(i: Obj): Omit<ChatMessage, 'parts'> | null {
  const id = str(i.id);
  const role = i.role === 'user' || i.role === 'assistant' ? i.role : null;
  if (!id || !role) return null;
  const time = (i.time ?? {}) as Obj;
  const model = (i.model ?? {}) as Obj;
  const tokens = (i.tokens ?? null) as Obj | null;
  return {
    id,
    role,
    createdAt: num(time.created) ?? Date.now(),
    completedAt: num(time.completed),
    providerId: str(i.providerID) ?? str(model.providerID),
    modelId: str(i.modelID) ?? str(model.modelID),
    agent: str(i.agent) ?? str(i.mode),
    error: errorText(i.error),
    tokens: tokens
      ? { input: num(tokens.input) ?? 0, output: num(tokens.output) ?? 0, reasoning: num(tokens.reasoning) ?? 0 }
      : undefined,
    cost: num(i.cost),
  };
}

export function toMessages(list: { info: Obj; parts: Obj[] }[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (const m of list) {
    const info = toMessageInfo(m.info);
    if (!info) continue;
    out.push({ ...info, parts: m.parts.map(toPart).filter((p): p is ChatPart => !!p) });
  }
  return out;
}

export function toPermission(p: Obj): ChatPermission | null {
  const id = str(p.id);
  if (!id) return null;
  const meta = (p.metadata ?? {}) as Obj;
  const tool = (p.tool ?? {}) as Obj;
  return {
    id,
    permission: str(p.permission) ?? str(p.type) ?? 'action',
    patterns: Array.isArray(p.patterns)
      ? (p.patterns as string[])
      : Array.isArray(p.pattern)
        ? (p.pattern as string[])
        : [],
    title: str(p.title) ?? str(meta.command) ?? str(meta.filePath) ?? str(meta.description),
    callId: str(tool.callID) ?? str(p.callID),
  };
}

export function toQuestion(q: Obj): ChatQuestion | null {
  const id = str(q.id);
  if (!id || !Array.isArray(q.questions)) return null;
  return {
    id,
    questions: (q.questions as Obj[]).map((x) => ({
      question: str(x.question) ?? '',
      header: str(x.header) ?? '',
      multiple: !!x.multiple,
      options: Array.isArray(x.options)
        ? (x.options as Obj[]).map((o) => ({ label: str(o.label) ?? '', description: str(o.description) }))
        : [],
    })),
  };
}

/** Upsert a part into a message list (keeps order of first appearance). */
export function applyPart(messages: ChatMessage[], part: ChatPart): void {
  let msg = messages.find((m) => m.id === part.messageId);
  if (!msg) {
    msg = { id: part.messageId, role: 'assistant', createdAt: Date.now(), parts: [] };
    messages.push(msg);
  }
  const i = msg.parts.findIndex((p) => p.id === part.id);
  if (i >= 0) msg.parts[i] = part;
  else msg.parts.push(part);
}

export function applyDelta(
  messages: ChatMessage[],
  messageId: string,
  partId: string,
  field: string,
  delta: string,
): void {
  const part = messages.find((m) => m.id === messageId)?.parts.find((p) => p.id === partId);
  if (part && field === 'text') part.text = (part.text ?? '') + delta;
}

export function applyMessage(messages: ChatMessage[], info: Omit<ChatMessage, 'parts'>): void {
  const i = messages.findIndex((m) => m.id === info.id);
  if (i >= 0) messages[i] = { ...messages[i]!, ...info, parts: messages[i]!.parts };
  else {
    messages.push({ ...info, parts: [] });
    messages.sort((a, b) => a.createdAt - b.createdAt);
  }
}

/** A short, human label for what a tool is doing (used in status pills and transcripts). */
export function toolVerb(
  name: string,
): 'Reading' | 'Searching' | 'Editing' | 'Running' | 'Planning' | 'Delegating' | 'Working' {
  const n = name.toLowerCase();
  if (/todo/.test(n)) return 'Planning';
  if (/(^|_)(read|list|ls|view)$/.test(n) || n === 'read') return 'Reading';
  if (/(grep|glob|search|find|webfetch|fetch|websearch|codesearch)/.test(n)) return 'Searching';
  if (/(edit|write|patch|multiedit|apply)/.test(n)) return 'Editing';
  if (/(bash|shell|exec|run)/.test(n)) return 'Running';
  if (/todo/.test(n)) return 'Planning';
  if (/(task|agent)/.test(n)) return 'Delegating';
  return 'Working';
}

export interface RetryStatus {
  type?: string;
  attempt?: number;
  message?: string;
  next?: number;
  action?: { reason?: string; title?: string; message?: string; link?: string };
}

/** OpenCode's retry status, with usage-limit refusals called out so the UI can say so plainly. */
export function toRetry(st: RetryStatus): NonNullable<ChatState['retry']> {
  const a = st.action;
  const limited = !!a && /limit|quota|exceeded/i.test(`${a.reason ?? ''} ${st.message ?? ''}`);
  return {
    attempt: st.attempt ?? 0,
    message: st.message ?? 'Retrying…',
    ...(typeof st.next === 'number' ? { next: st.next } : {}),
    ...(limited
      ? {
          limit: {
            title: a.title ?? 'Usage limit reached',
            message: st.message ?? a.message ?? '',
            ...(a.link && /^https:\/\//.test(a.link) ? { link: a.link } : {}),
          },
        }
      : {}),
  };
}
