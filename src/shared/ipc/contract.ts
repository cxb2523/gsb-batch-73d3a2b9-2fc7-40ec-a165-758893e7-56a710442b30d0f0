// Typed IPC contract. Every renderer -> main request payload is validated with zod in main.
// Responses are typed (not re-validated): main is the trusted side.
import { z } from 'zod';
import type {
  AdapterInfo,
  AppInfo,
  ChainEntry,
  Checkpoint,
  ConfirmPreview,
  Conflict,
  FileNode,
  GitBranch,
  GitStatus,
  McpCheck,
  McpPreset,
  McpServer,
  MemoryFile,
  SkillInfo,
  SkillInstallPreview,
  SkillPermissionRule,
  TeamMessage,
  TeamTask,
  RoutingRule,
  ChatAgentOption,
  ChatEvent,
  ChatModelOption,
  ClaudeAuthInfo,
  ChatState,
  UsageSummary,
  HistoryHit,
  QualityStep,
  QualityRun,
  CompareRun,
  ConnectionTest,
  DataSnapshot,
  GatewayStatus,
  LogEntry,
  ModelInfo,
  Project,
  ProviderProfile,
  Session,
  Settings,
  Workspace,
} from '../types';

/** Declare a channel: def<ResponseType>()(requestSchema). */
const def =
  <Res>() =>
  <Req extends z.ZodType>(req: Req) => ({ req, res: undefined as unknown as Res });

export const Empty = z.undefined().or(z.null()).optional();
export const Id = z.string().min(1).max(128);
export const Name = z.string().trim().min(1).max(120);
/** A project-relative path: no absolute paths, no "..", no NUL. */
export const RelPath = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (p) => !p.includes('\0') && !/^([a-zA-Z]:|[\\/])/.test(p) && !p.split(/[\\/]/).includes('..'),
    'Invalid relative path',
  );
export const MemoryRel = z.string().regex(/^(AGENTS\.md|\.agentbase\/memory\/[A-Za-z0-9][A-Za-z0-9 _.-]{0,80}\.md)$/);
export const SkillRefSchema = z.object({
  scope: z.enum(['project', 'global']),
  source: z.enum(['opencode', 'claude', 'agents']),
  name: z
    .string()
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
    .max(64),
  projectId: Id.nullable(),
});
export const HttpUrl = z.url({ protocol: /^https?$/ }).max(2048);

export const SettingsPatch = z
  .object({
    theme: z.enum(['dark', 'light']),
    accent: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    scrollback: z.number().int().min(500).max(100_000),
    notifications: z.boolean(),
    firstRunAcknowledged: z.boolean(),
    terminalFontSize: z.number().int().min(8).max(32),
    sidebarCollapsed: z.boolean(),
    qualityGateOnIdle: z.boolean(),
    teamMaxDepth: z.number().int().min(1).max(20),
    teamPairRatePerMin: z.number().int().min(1).max(120),
    statusIdleSeconds: z.number().min(0.5).max(120),
    waitingPatterns: z
      .array(
        z
          .string()
          .min(1)
          .max(200)
          .refine((p) => {
            try {
              new RegExp(p);
              return true;
            } catch {
              return false;
            }
          }, 'Invalid regular expression'),
      )
      .max(30),
  })
  .partial()
  .strict();

export const invokeContract = {
  'app:info': def<AppInfo>()(Empty),
  'window:minimize': def<void>()(Empty),
  'window:toggleMaximize': def<boolean>()(Empty),
  'window:close': def<void>()(Empty),
  'settings:get': def<Settings>()(Empty),
  'settings:set': def<Settings>()(SettingsPatch),
  'log:tail': def<LogEntry[]>()(z.object({ limit: z.number().int().min(1).max(5000) }).optional()),
  'shell:openExternal': def<void>()(z.object({ url: z.url({ protocol: /^https?$/ }) })),

  // ---- projects / workspaces / sessions (M2)
  'data:snapshot': def<DataSnapshot>()(Empty),
  'dialog:pickFolder': def<string | null>()(Empty),
  /** Pick a file inside the session's folder; returns a project-relative path. */
  'dialog:pickFile': def<string | null>()(z.object({ sessionId: Id })),
  'projects:add': def<Project>()(z.object({ path: z.string().min(1).max(4096) })),
  'projects:update': def<void>()(z.object({ id: Id, name: Name.optional(), blockFreeCloud: z.boolean().optional() })),
  'projects:remove': def<void>()(z.object({ id: Id })),
  'projects:reveal': def<void>()(z.object({ id: Id })),
  'workspaces:create': def<Workspace>()(z.object({ projectId: Id, name: Name })),
  'workspaces:update': def<void>()(
    z.object({
      id: Id,
      name: Name.optional(),
      layout: z.object({ columns: z.number().int().min(1).max(4), focusSessionId: Id.nullable() }).optional(),
      providerMode: z.enum(['cloud', 'local']).optional(),
      modelMode: z.enum(['gateway', 'direct']).optional(),
      claimsEnabled: z.boolean().optional(),
      routingEnabled: z.boolean().optional(),
    }),
  ),
  'workspaces:delete': def<void>()(z.object({ id: Id })),
  'sessions:create': def<Session>()(
    z.object({
      workspaceId: Id,
      adapterId: z.string().regex(/^[a-z0-9-]{1,32}$/),
      taskTitle: z.string().max(200),
      command: z.string().max(1024).optional(),
      args: z.array(z.string().max(4096)).max(64).optional(),
      start: z.boolean().default(true),
    }),
  ),
  'sessions:update': def<void>()(
    z.object({ id: Id, name: Name.optional(), taskTitle: z.string().max(200).optional() }),
  ),
  'sessions:reorder': def<void>()(z.object({ workspaceId: Id, ids: z.array(Id).max(64) })),
  'sessions:start': def<Session>()(z.object({ id: Id, resume: z.boolean().optional() })),
  'sessions:stop': def<void>()(z.object({ id: Id })),
  'sessions:restart': def<Session>()(z.object({ id: Id })),
  'sessions:close': def<void>()(z.object({ id: Id })),
  'sessions:resumable': def<string[]>()(Empty),
  'sessions:resumeAll': def<void>()(z.object({ ids: z.array(Id).max(64), mode: z.enum(['resume', 'dismiss']) })),
  'sessions:launchInfo': def<{ display: string | null; configPath: string | null }>()(z.object({ id: Id })),
  'pty:write': def<void>()(z.object({ id: Id, data: z.string().max(64 * 1024) })),
  'pty:resize': def<void>()(
    z.object({ id: Id, cols: z.number().int().min(2).max(1000), rows: z.number().int().min(2).max(500) }),
  ),
  'pty:scrollback': def<{ run: number; end: number; data: string }>()(z.object({ id: Id })),
  'adapters:list': def<AdapterInfo[]>()(z.object({ refresh: z.boolean().optional() }).optional()),
  'adapters:install': def<Session>()(z.object({ id: z.string().regex(/^[a-z0-9-]{1,32}$/), workspaceId: Id })),
  'claude:authStatus': def<ClaudeAuthInfo>()(z.object({}).optional()),
  // Opens a visible terminal card running `claude auth login` (or logout); Claude Code owns the flow.
  'claude:auth': def<Session>()(z.object({ action: z.enum(['login', 'logout']), workspaceId: Id })),

  // ---- providers / gateway (M3)
  'providers:list': def<ProviderProfile[]>()(Empty),
  'providers:upsert': def<ProviderProfile>()(
    z.object({
      id: Id.optional(),
      label: Name,
      baseURL: HttpUrl,
      modelsURL: HttpUrl.nullable().optional(),
      privacyClass: z.enum(['free-cloud', 'paid-cloud', 'local']),
      rateLimitHints: z
        .object({
          rpm: z.number().int().positive().max(1_000_000).optional(),
          rpd: z.number().int().positive().max(100_000_000).optional(),
          tokensPerDay: z.number().int().positive().max(10_000_000_000).optional(),
          warnAt: z.number().min(0.1).max(1).optional(),
        })
        .optional(),
      injectUsage: z.boolean().optional(),
    }),
  ),
  'providers:remove': def<void>()(z.object({ id: Id })),
  'providers:setKey': def<void>()(z.object({ id: Id, key: z.string().min(1).max(4096) })),
  'providers:clearKey': def<void>()(z.object({ id: Id })),
  'providers:test': def<ConnectionTest>()(z.object({ id: Id })),
  'providers:fetchModels': def<{ models: ModelInfo[]; source: 'endpoint' | 'opencode-cli'; test: ConnectionTest }>()(
    z.object({ id: Id }),
  ),
  'models:list': def<ModelInfo[]>()(z.object({ providerId: Id.optional() }).optional()),
  'models:setFlags': def<void>()(
    z.object({
      providerId: Id,
      modelId: z.string().min(1).max(300),
      pinned: z.boolean().optional(),
      free: z.boolean().nullable().optional(),
    }),
  ),
  'chain:get': def<ChainEntry[]>()(z.object({ workspaceId: Id })),
  'chain:set': def<void>()(
    z.object({
      workspaceId: Id,
      entries: z.array(z.object({ providerId: Id, modelId: z.string().min(1).max(300) })).max(20),
    }),
  ),
  'gateway:status': def<GatewayStatus>()(Empty),

  // ---- git / worktrees / files / claims (M5)
  'git:status': def<GitStatus>()(z.object({ workspaceId: Id })),
  'git:diff': def<string>()(z.object({ workspaceId: Id, path: RelPath, staged: z.boolean() })),
  'git:stage': def<void>()(z.object({ workspaceId: Id, paths: z.array(RelPath).min(1).max(5000) })),
  'git:unstage': def<void>()(z.object({ workspaceId: Id, paths: z.array(RelPath).min(1).max(5000) })),
  'git:commit': def<string>()(z.object({ workspaceId: Id, message: z.string().trim().min(1).max(10_000) })),
  'git:branches': def<GitBranch[]>()(z.object({ workspaceId: Id })),
  'git:checkout': def<void>()(z.object({ workspaceId: Id, branch: z.string().min(1).max(250) })),
  'git:createBranch': def<void>()(
    z.object({ workspaceId: Id, name: z.string().min(1).max(250), checkout: z.boolean() }),
  ),
  'git:discardPreview': def<ConfirmPreview>()(z.object({ workspaceId: Id, paths: z.array(RelPath).min(1).max(5000) })),
  'git:discard': def<void>()(
    z.object({ workspaceId: Id, paths: z.array(RelPath).min(1).max(5000), token: z.string().length(32) }),
  ),
  'git:createPr': def<string>()(
    z.object({ workspaceId: Id, title: z.string().trim().min(1).max(250), body: z.string().max(20_000) }),
  ),
  'worktree:create': def<Workspace>()(z.object({ workspaceId: Id })),
  'worktree:removePreview': def<ConfirmPreview>()(z.object({ workspaceId: Id })),
  'worktree:remove': def<void>()(z.object({ workspaceId: Id, token: z.string().length(32) })),
  'fs:list': def<FileNode[]>()(
    z.object({ workspaceId: Id, rel: RelPath.or(z.literal('')), showIgnored: z.boolean().optional() }),
  ),
  'fs:open': def<void>()(z.object({ workspaceId: Id, rel: RelPath })),
  'fs:reveal': def<void>()(z.object({ workspaceId: Id, rel: RelPath.or(z.literal('')) })),
  'claims:conflicts': def<Conflict[]>()(Empty),
  'claims:resolve': def<void>()(z.object({ id: Id })),
  'claims:sessionFiles': def<{ path: string; lastTs: number }[]>()(z.object({ sessionId: Id })),
  'sessions:pause': def<{ mode: 'suspended' | 'interrupted' }>()(z.object({ id: Id })),
  'sessions:resume': def<void>()(z.object({ id: Id })),

  // ---- checkpoints (M6)
  'checkpoint:list': def<Checkpoint[]>()(z.object({ workspaceId: Id.optional(), sessionId: Id.optional() })),
  'checkpoint:create': def<Checkpoint | null>()(
    z.object({ workspaceId: Id, sessionId: Id.optional(), label: z.string().trim().max(200).optional() }),
  ),
  'checkpoint:previewRestore': def<ConfirmPreview & { checkpointId: string }>()(z.object({ checkpointId: Id })),
  'checkpoint:previewUndo': def<ConfirmPreview & { checkpointId: string }>()(z.object({ sessionId: Id })),
  // ---- memory / MCP / skills (M7)
  'memory:list': def<MemoryFile[]>()(z.object({ projectId: Id })),
  'memory:read': def<string>()(z.object({ projectId: Id, rel: MemoryRel })),
  'memory:write': def<void>()(z.object({ projectId: Id, rel: MemoryRel, content: z.string().max(2 * 1024 * 1024) })),
  'memory:create': def<string>()(z.object({ projectId: Id, name: z.string().trim().min(1).max(80) })),
  'memory:append': def<void>()(
    z.object({ projectId: Id, rel: MemoryRel, text: z.string().min(1).max(200_000), source: z.string().max(120) }),
  ),
  'memory:trash': def<void>()(z.object({ projectId: Id, rel: MemoryRel })),
  'mcp:list': def<McpServer[]>()(z.object({ projectId: Id.nullable().optional() })),
  'mcp:presets': def<McpPreset[]>()(Empty),
  'mcp:upsert': def<McpServer>()(
    z.object({
      id: Id.optional(),
      projectId: Id.nullable(),
      name: z.string().min(1).max(41),
      type: z.enum(['local', 'remote']),
      command: z.array(z.string().max(4096)).max(64),
      url: HttpUrl.nullable(),
      env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string().max(8192)),
      headers: z.record(z.string().regex(/^[A-Za-z0-9-]+$/), z.string().max(8192)),
      secretKeys: z.array(z.string().regex(/^(env|header):[A-Za-z0-9_-]+$/)).max(32),
      enabled: z.boolean(),
      preset: z.string().max(40).nullable(),
    }),
  ),
  'mcp:remove': def<void>()(z.object({ id: Id })),
  'mcp:toggle': def<void>()(z.object({ id: Id, enabled: z.boolean() })),
  'mcp:setSecret': def<void>()(z.object({ id: Id, key: z.string().max(80), value: z.string().min(1).max(8192) })),
  'mcp:check': def<McpCheck>()(z.object({ id: Id, projectId: Id.nullable() })),
  'skills:scan': def<SkillInfo[]>()(z.object({ projectId: Id.nullable() })),
  'skills:read': def<string>()(SkillRefSchema),
  'skills:write': def<void>()(SkillRefSchema.extend({ content: z.string().max(512 * 1024) })),
  'skills:create': def<void>()(
    SkillRefSchema.extend({
      description: z.string().trim().min(1).max(1024),
      folders: z.array(z.enum(['scripts', 'references', 'assets'])).max(3),
    }),
  ),
  'skills:previewInstall': def<SkillInstallPreview>()(
    z.object({
      source: z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('github'), url: z.string().min(3).max(500) }),
        z.object({ kind: z.literal('local'), path: z.string().min(1).max(4096) }),
      ]),
      scope: z.enum(['project', 'global']),
      projectId: Id.nullable(),
    }),
  ),
  'skills:install': def<string[]>()(
    z.object({
      token: z.string().length(32),
      stagingId: Id,
      names: z.array(z.string().max(64)).min(1).max(50),
      scope: z.enum(['project', 'global']),
      projectId: Id.nullable(),
    }),
  ),
  'skills:permissions': def<SkillPermissionRule[]>()(z.object({ projectId: Id.nullable() })),
  'skills:setPermission': def<void>()(
    z.object({
      projectId: Id.nullable(),
      agent: z
        .string()
        .regex(/^[a-z0-9-]{1,40}$/)
        .nullable(),
      pattern: z.string().regex(/^[a-z0-9*?-]{1,64}$/),
      permission: z.enum(['allow', 'ask', 'deny']).nullable(),
    }),
  ),
  'skills:trash': def<void>()(SkillRefSchema),

  // ---- agent teams (M8)
  'team:messages': def<TeamMessage[]>()(z.object({ workspaceId: Id })),
  'team:tasks': def<TeamTask[]>()(z.object({ workspaceId: Id })),
  'team:send': def<TeamMessage>()(z.object({ workspaceId: Id, to: Id, text: z.string().trim().min(1).max(20_000) })),
  'team:assign': def<TeamTask>()(
    z.object({
      workspaceId: Id,
      to: Id.nullable(),
      title: z.string().trim().min(1).max(200),
      details: z.string().max(20_000),
    }),
  ),
  'team:updateTask': def<TeamTask>()(
    z.object({
      id: Id,
      status: z.enum(['todo', 'in_progress', 'done']).optional(),
      assignee: Id.nullable().optional(),
    }),
  ),
  'team:spawnForTask': def<Session>()(z.object({ taskId: Id, adapterId: z.string().regex(/^[a-z0-9-]{1,32}$/) })),
  'team:setLead': def<void>()(z.object({ sessionId: Id, mission: z.string().max(20_000) })),
  'team:pause': def<void>()(z.object({ sessionId: Id, paused: z.boolean() })),

  // ---- routing / quality gate / compare (M9)
  'routing:get': def<RoutingRule[]>()(z.object({ workspaceId: Id })),
  'routing:set': def<void>()(
    z.object({
      workspaceId: Id,
      rules: z
        .array(
          z.object({
            name: Name,
            match: z.object({
              kind: z.enum(['planning', 'execution', 'any']).optional(),
              textPattern: z
                .string()
                .max(300)
                .refine((p) => {
                  try {
                    new RegExp(p);
                    return true;
                  } catch {
                    return false;
                  }
                }, 'Invalid regular expression')
                .optional(),
              hasToolResults: z.boolean().optional(),
              minPromptChars: z.number().int().min(0).max(10_000_000).optional(),
            }),
            providerId: Id,
            modelId: z.string().min(1).max(300),
            enabled: z.boolean(),
          }),
        )
        .max(20),
    }),
  ),
  'quality:getConfig': def<QualityStep[]>()(z.object({ projectId: Id })),
  'quality:setConfig': def<void>()(
    z.object({
      projectId: Id,
      steps: z
        .array(
          z.object({ name: Name, command: z.string().min(1).max(1024), args: z.array(z.string().max(4096)).max(64) }),
        )
        .max(10),
    }),
  ),
  'quality:run': def<QualityRun | null>()(z.object({ sessionId: Id })),
  'quality:latest': def<QualityRun[]>()(z.object({ workspaceId: Id })),
  'quality:report': def<string>()(z.object({ runId: Id })),
  'compare:start': def<CompareRun>()(
    z.object({
      baseWorkspaceId: Id,
      prompt: z.string().trim().min(1).max(20_000),
      adapterId: z.string().regex(/^[a-z0-9-]{1,32}$/),
      command: z.string().max(1024).optional(),
      args: z.array(z.string().max(4096)).max(64).optional(),
      models: z
        .array(z.object({ providerId: Id, modelId: z.string().min(1).max(300) }))
        .min(1)
        .max(6),
    }),
  ),
  'compare:list': def<CompareRun[]>()(z.object({ projectId: Id })),
  'compare:diff': def<string>()(z.object({ entryId: Id })),
  'compare:apply': def<void>()(z.object({ entryId: Id })),
  'compare:discard': def<void>()(z.object({ runId: Id })),

  // ---- native chat (OpenCode engine)
  'chat:snapshot': def<ChatState | null>()(z.object({ id: Id })),
  'chat:send': def<void>()(z.object({ id: Id, text: z.string().trim().min(1).max(100_000) })),
  'chat:stop': def<void>()(z.object({ id: Id })),
  'chat:permission': def<void>()(
    z.object({ id: Id, requestId: z.string().min(1).max(200), reply: z.enum(['once', 'always', 'reject']) }),
  ),
  'chat:question': def<void>()(
    z.object({
      id: Id,
      requestId: z.string().min(1).max(200),
      answers: z
        .array(z.array(z.string().max(2000)).max(20))
        .max(20)
        .nullable(),
    }),
  ),
  'chat:models': def<{ models: ChatModelOption[]; defaults: Record<string, string> }>()(z.object({ id: Id })),
  'chat:agents': def<ChatAgentOption[]>()(z.object({ id: Id })),
  'chat:measureSpeed': def<{ measured: number; failed: number; limited: boolean }>()(z.object({ id: Id })),
  'chat:select': def<void>()(
    z.object({
      id: Id,
      model: z.object({ providerID: z.string().min(1).max(200), modelID: z.string().min(1).max(300) }).nullable(),
      agent: z.string().max(100).nullable(),
    }),
  ),
  'chat:new': def<void>()(z.object({ id: Id })),
  'sessions:send': def<void>()(z.object({ id: Id, text: z.string().trim().min(1).max(100_000) })),

  // ---- usage / history / about (M10)
  'usage:summary': def<UsageSummary>()(
    z.object({ from: z.number().int().min(0), to: z.number().int().min(0), workspaceId: Id.optional() }),
  ),
  'usage:exportCsv': def<string | null>()(z.object({ from: z.number().int().min(0), to: z.number().int().min(0) })),
  'history:search': def<HistoryHit[]>()(
    z.object({
      query: z.string().max(500),
      projectId: Id.optional(),
      sessionId: Id.optional(),
      from: z.number().int().optional(),
      to: z.number().int().optional(),
    }),
  ),
  'history:replay': def<{ t: number; d: string }[]>()(z.object({ sessionId: Id })),
  'app:paths': def<{ userData: string; logs: string; transcripts: string; checkpoints: string }>()(Empty),
  'app:openPath': def<void>()(z.object({ which: z.enum(['userData', 'logs']) })),

  'checkpoint:restore': def<{ written: number; deleted: string[] }>()(
    z.object({ checkpointId: Id, token: z.string().length(32) }),
  ),
} as const;

export type InvokeContract = typeof invokeContract;
export type InvokeChannel = keyof InvokeContract;
export type InvokeReq<C extends InvokeChannel> = z.input<InvokeContract[C]['req']>;
export type InvokeReqParsed<C extends InvokeChannel> = z.output<InvokeContract[C]['req']>;
export type InvokeRes<C extends InvokeChannel> = InvokeContract[C]['res'];

/** Main -> renderer push events. */
const ev = <T>() => undefined as unknown as T;
export const eventContract = {
  'log:entry': ev<LogEntry>(),
  'settings:changed': ev<Settings>(),
  'data:changed': ev<{ reason: string }>(),
  'session:updated': ev<Session>(),
  'gateway:notice': ev<{ kind: 'info' | 'warn' | 'error'; text: string }>(),
  'gateway:status': ev<GatewayStatus>(),
  'ui:focusSession': ev<{ sessionId: string }>(),
  'conflict:detected': ev<Conflict>(),
  'checkpoint:created': ev<Checkpoint>(),
  'quality:result': ev<QualityRun>(),
  'chat:event': ev<{ sessionId: string; event: ChatEvent }>(),
  'team:event': ev<{
    workspaceId: string;
    kind: 'message' | 'read' | 'delivered' | 'task' | 'blocked';
    text: string;
  }>(),
  'checkpoint:restored': ev<{ checkpointId: string; workspaceId: string }>(),
  'claims:changed': ev<{ root: string }>(),
  'pty:data': ev<{ sessionId: string; run: number; offset: number; data: string }>(),
} as const;
export type EventMap = { [K in keyof typeof eventContract]: (typeof eventContract)[K] };
export type EventName = keyof EventMap;
export const EVENT_NAMES = Object.keys(eventContract) as EventName[];

export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: string };
