// Domain types shared by main and renderer. Plain data only (structured-clone safe).

export type SessionStatus = 'starting' | 'working' | 'waiting' | 'idle' | 'error' | 'exited';

export interface Project {
  id: string;
  name: string;
  path: string;
  blockFreeCloud: boolean;
  sortOrder: number;
  createdAt: number;
}

export type ProviderMode = 'cloud' | 'local';

export interface Workspace {
  id: string;
  projectId: string;
  name: string;
  ordinal: number;
  worktreePath: string | null;
  branch: string | null;
  providerMode: ProviderMode;
  /** gateway: agents talk to AgentBase's local proxy; direct: agents use their own providers. */
  modelMode: 'gateway' | 'direct';
  routingEnabled: boolean;
  claimsEnabled: boolean;
  layout: WorkspaceLayout;
  createdAt: number;
}

export interface WorkspaceLayout {
  columns: number; // 1-4
  focusSessionId: string | null;
}

export interface Session {
  id: string;
  workspaceId: string;
  adapterId: string;
  name: string;
  taskTitle: string;
  ordinal: number;
  cwd: string;
  command: string | null; // custom adapter only
  args: string[];
  status: SessionStatus;
  exitCode: number | null;
  resumeRef: string | null;
  isLead: boolean;
  mission: string | null;
  createdAt: number;
  lastActiveAt: number;
  /** Runtime only: the process is suspended (POSIX SIGSTOP). */
  paused?: boolean;
  /** Team messages are held for this session (the user took over). */
  teamPaused: boolean;
  /** Runtime only: why the agent's own approval prompts look disabled, if they do. */
  approvalsOff?: string | null;
}

export type PrivacyClass = 'free-cloud' | 'paid-cloud' | 'local';

export interface RateLimitHints {
  rpm?: number;
  rpd?: number;
  /** Optional budget: stop using this provider after this many tokens per day. */
  tokensPerDay?: number;
  /** Warn at this fraction of a limit (default 0.8). */
  warnAt?: number;
}

export interface ProviderProfile {
  id: string;
  label: string;
  kind: 'openai-compatible';
  baseURL: string;
  modelsURL: string | null;
  privacyClass: PrivacyClass;
  rateLimitHints: RateLimitHints;
  injectUsage: boolean;
  builtin: boolean;
  help: string | null;
  hasKey: boolean;
}

export interface ModelInfo {
  providerId: string;
  modelId: string;
  displayName: string | null;
  isFree: boolean;
  pinned: boolean;
  contextLength: number | null;
  fetchedAt: number;
}

export interface ChainEntry {
  providerId: string;
  modelId: string;
}

export interface RoutingRule {
  id: string;
  name: string;
  match: RoutingMatch;
  providerId: string;
  modelId: string;
  enabled: boolean;
}

export interface RoutingMatch {
  /** Turn kind detected from the request. */
  kind?: 'planning' | 'execution' | 'any';
  /** Case-insensitive regex tested against the latest user/system text. */
  textPattern?: string;
  /** Requests whose messages carry tool results (routine execute loop). */
  hasToolResults?: boolean;
  minPromptChars?: number;
}

export interface ConnectionTest {
  ok: boolean;
  status: number | null;
  latencyMs: number;
  modelCount: number;
  sample: string[];
  message: string;
}

export interface ProviderMeter {
  providerId: string;
  label: string;
  rpm: number;
  rpd: number;
  rpmLimit: number | null;
  rpdLimit: number | null;
  errors429Today: number;
  inflight: number;
}

export interface GatewayStatus {
  running: boolean;
  port: number | null;
  meters: ProviderMeter[];
}

export interface GitFile {
  path: string;
  from?: string;
  index: string;
  workingDir: string;
  group: 'conflicted' | 'staged' | 'unstaged' | 'untracked';
  /** Sessions that changed this file (from file claims tracking). */
  sessionIds: string[];
}

export interface GitStatus {
  isRepo: boolean;
  root: string;
  branch: string | null;
  tracking: string | null;
  ahead: number;
  behind: number;
  detached: boolean;
  files: GitFile[];
}

export interface GitBranch {
  name: string;
  current: boolean;
  remote: boolean;
}

export interface FileNode {
  name: string;
  rel: string;
  dir: boolean;
  ignored: boolean;
  sessionIds: string[];
}

export interface Conflict {
  id: string;
  root: string;
  path: string;
  sessionIds: string[];
  kind: 'overlap' | 'claim';
  detectedAt: number;
  resolvedAt: number | null;
}

/** A destructive action waiting for explicit confirmation. */
export interface ConfirmPreview {
  token: string;
  title: string;
  summary: string;
  items: string[];
  diff?: string;
}

export interface Checkpoint {
  id: string;
  workspaceId: string;
  sessionId: string | null;
  sha: string;
  label: string;
  kind: 'turn' | 'manual' | 'safety';
  /** Change size relative to the previous checkpoint of the same folder. */
  files: number;
  insertions: number;
  deletions: number;
  createdAt: number;
}

export interface MemoryFile {
  rel: string;
  name: string;
  size: number;
  mtime: number;
  exists: boolean;
}

export interface McpServer {
  id: string;
  projectId: string | null;
  name: string;
  type: 'local' | 'remote';
  command: string[];
  url: string | null;
  env: Record<string, string>;
  headers: Record<string, string>;
  /** Names of env vars / headers whose values are stored encrypted ("env:VAR" / "header:Name"). */
  secretKeys: string[];
  /** Which of the secretKeys have a stored value. */
  secretsSet: string[];
  enabled: boolean;
  preset: string | null;
}

export interface McpPreset {
  id: string;
  label: string;
  description: string;
  type: 'local' | 'remote';
  command: string[];
  url?: string;
  env: { name: string; description: string; secret: boolean; required: boolean }[];
  headers?: { name: string; description: string; secret: boolean }[];
  notes: string;
  source: string;
}

export interface McpCheck {
  ok: boolean;
  tools: string[];
  message: string;
}

export type SkillScope = 'project' | 'global';
export type SkillSource = 'opencode' | 'claude' | 'agents';
export type SkillPermissionValue = 'allow' | 'ask' | 'deny';

export interface SkillRef {
  scope: SkillScope;
  source: SkillSource;
  name: string;
  projectId: string | null;
}

export interface SkillInfo extends SkillRef {
  dir: string;
  title: string | null;
  description: string | null;
  errors: string[];
  warnings: string[];
  flags: string[];
  files: string[];
  permission: SkillPermissionValue | null;
}

export interface SkillPermissionRule {
  id: string;
  projectId: string | null;
  agent: string | null;
  pattern: string;
  permission: SkillPermissionValue;
}

export interface SkillInstallPreview {
  token: string;
  stagingId: string;
  origin: string;
  skills: {
    name: string;
    skillMd: string;
    files: { rel: string; size: number; preview: string | null }[];
    flags: string[];
    errors: string[];
    exists: boolean;
  }[];
}

export interface TeamMessage {
  id: string;
  workspaceId: string;
  from: string | null;
  to: string;
  body: string;
  depth: number;
  taskId: string | null;
  createdAt: number;
  deliveredAt: number | null;
  readAt: number | null;
}

export interface TeamTask {
  id: string;
  workspaceId: string;
  title: string;
  details: string;
  assignee: string | null;
  creator: string | null;
  status: 'todo' | 'in_progress' | 'done';
  result: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface QualityStep {
  name: string;
  command: string;
  args: string[];
}

export interface QualityStepResult {
  name: string;
  code: number;
  durationMs: number;
  output: string;
}

export interface QualityRun {
  id: string;
  sessionId: string;
  workspaceId: string;
  startedAt: number;
  finishedAt: number | null;
  passed: boolean | null;
  results: QualityStepResult[];
}

export interface CompareEntry {
  id: string;
  runId: string;
  workspaceId: string;
  sessionId: string;
  providerId: string | null;
  modelId: string | null;
  label: string;
}

export interface CompareRun {
  id: string;
  projectId: string;
  baseWorkspaceId: string;
  prompt: string;
  createdAt: number;
  appliedEntry: string | null;
  entries: CompareEntry[];
}

export interface HistoryHit {
  sessionId: string;
  sessionName: string;
  workspaceId: string;
  projectId: string;
  ts: number;
  snippet: string;
}

export interface UsageSummary {
  from: number;
  to: number;
  totals: {
    requests: number;
    promptTokens: number;
    completionTokens: number;
    errors: number;
    e429: number;
    fallbacks: number;
  };
  byDay: { day: string; provider: string; requests: number; tokens: number }[];
  byModel: {
    provider: string;
    model: string;
    requests: number;
    promptTokens: number;
    completionTokens: number;
    errors: number;
    avgLatencyMs: number;
  }[];
  bySession: { sessionId: string | null; name: string; requests: number; tokens: number }[];
  byProvider: {
    provider: string;
    label: string;
    requests: number;
    tokens: number;
    errors: number;
    e429: number;
    fallbacks: number;
  }[];
  byRule: { rule: string; requests: number }[];
}

// ---------------------------------------------------------------- native chat (OpenCode engine)

export type ToolStatus = 'pending' | 'running' | 'completed' | 'error';

export interface ChatPart {
  id: string;
  messageId: string;
  type: 'text' | 'reasoning' | 'tool' | 'file' | 'step-start' | 'step-finish' | 'patch' | 'other';
  text?: string;
  startedAt?: number;
  endedAt?: number;
  tool?: {
    name: string;
    callId: string;
    status: ToolStatus;
    title?: string;
    input?: Record<string, unknown>;
    output?: string;
    error?: string;
  };
  file?: { filename?: string; mime: string };
  files?: string[]; // patch parts
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  createdAt: number;
  completedAt?: number;
  providerId?: string;
  modelId?: string;
  agent?: string;
  error?: string;
  tokens?: { input: number; output: number; reasoning: number };
  cost?: number;
  parts: ChatPart[];
}

export interface ChatPermission {
  id: string;
  permission: string;
  patterns: string[];
  title?: string;
  callId?: string;
}

export interface ChatQuestion {
  id: string;
  questions: {
    question: string;
    header: string;
    options: { label: string; description?: string }[];
    multiple?: boolean;
  }[];
}

export interface ChatModelRef {
  providerID: string;
  modelID: string;
}

export interface ChatState {
  sessionId: string;
  ready: boolean;
  busy: boolean;
  retry: {
    attempt: number;
    message: string;
    /** When OpenCode retries next (epoch ms). */
    next?: number;
    /** The provider refused because a usage limit (e.g. the free tier's) was reached. */
    limit?: { title: string; message: string; link?: string };
  } | null;
  messages: ChatMessage[];
  permissions: ChatPermission[];
  questions: ChatQuestion[];
  error: string | null;
  model: ChatModelRef | null;
  agent: string | null;
}

export type ChatEvent =
  | { type: 'snapshot'; state: ChatState }
  | { type: 'message'; message: Omit<ChatMessage, 'parts'> }
  | { type: 'part'; part: ChatPart }
  | { type: 'delta'; messageId: string; partId: string; field: string; delta: string }
  | { type: 'busy'; busy: boolean; retry: ChatState['retry'] }
  | { type: 'permissions'; permissions: ChatPermission[] }
  | { type: 'questions'; questions: ChatQuestion[] }
  | { type: 'error'; message: string | null }
  | { type: 'selection'; model: ChatModelRef | null; agent: string | null };

export interface ChatModelOption {
  providerId: string;
  providerName: string;
  id: string;
  name: string;
  free: boolean;
  reasoning: boolean;
  /** Measured time to first text or tool call on this machine (ms), when known. */
  speedMs?: number;
  /** Whether this model's tool calls have been well-formed on this machine. */
  toolHealth?: 'good' | 'bad' | 'unknown';
  toolCalls?: number;
  toolErrors?: number;
}

export interface ChatAgentOption {
  name: string;
  description: string;
  color?: string;
}

export interface DataSnapshot {
  projects: Project[];
  workspaces: Workspace[];
  sessions: Session[];
}

export interface AdapterInfo {
  id: string;
  label: string;
  usesGateway: boolean;
  installed: boolean;
  version?: string;
  major?: number;
  path?: string;
  error?: string;
  install?: { display: string; description: string };
}

/** Claude Code sign-in state (from `claude auth status`; never includes credentials). */
export interface ClaudeAuthInfo {
  installed: boolean;
  loggedIn: boolean;
  method?: string;
  plan?: string;
  email?: string;
  expiresAt?: string;
  error?: string;
}

export interface AppInfo {
  name: string;
  version: string;
  platform: string;
  electron: string;
  node: string;
  userDataPath: string;
}

export interface LogEntry {
  ts: number;
  level: 'debug' | 'info' | 'warn' | 'error';
  scope: string;
  msg: string;
  data?: unknown;
}

export interface Settings {
  theme: 'dark' | 'light';
  accent: string;
  scrollback: number;
  notifications: boolean;
  firstRunAcknowledged: boolean;
  terminalFontSize: number;
  sidebarCollapsed: boolean;
  qualityGateOnIdle: boolean;
  teamMaxDepth: number;
  teamPairRatePerMin: number;
  /** Seconds without output before a session counts as idle. */
  statusIdleSeconds: number;
  /** Extra regexes (one per entry) that mean "waiting for you", on top of the adapter's. */
  waitingPatterns: string[];
}

export const DEFAULT_SETTINGS: Settings = {
  theme: 'dark',
  accent: '#3ecf8e',
  scrollback: 5000,
  notifications: true,
  firstRunAcknowledged: false,
  terminalFontSize: 13,
  sidebarCollapsed: false,
  qualityGateOnIdle: true,
  teamMaxDepth: 4,
  teamPairRatePerMin: 6,
  statusIdleSeconds: 2.5,
  waitingPatterns: [],
};
