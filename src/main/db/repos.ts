// Row <-> domain mapping and CRUD for projects, workspaces and sessions.
import { randomUUID } from 'node:crypto';
import type { Project, Session, SessionStatus, Workspace, WorkspaceLayout } from '@shared/types';
import type { DB } from './connection';

interface ProjectRow {
  id: string;
  name: string;
  path: string;
  block_free_cloud: number;
  sort_order: number;
  created_at: number;
}
interface WorkspaceRow {
  id: string;
  project_id: string;
  name: string;
  ordinal: number;
  worktree_path: string | null;
  branch: string | null;
  provider_mode: 'cloud' | 'local';
  model_mode: 'gateway' | 'direct';
  routing_enabled: number;
  claims_enabled: number;
  layout_json: string;
  created_at: number;
}
interface SessionRow {
  id: string;
  workspace_id: string;
  adapter_id: string;
  name: string;
  task_title: string;
  ordinal: number;
  cwd: string;
  command: string | null;
  args_json: string;
  status: SessionStatus;
  exit_code: number | null;
  resume_ref: string | null;
  is_lead: number;
  mission: string | null;
  team_paused: number;
  created_at: number;
  last_active_at: number;
}

const toProject = (r: ProjectRow): Project => ({
  id: r.id,
  name: r.name,
  path: r.path,
  blockFreeCloud: !!r.block_free_cloud,
  sortOrder: r.sort_order,
  createdAt: r.created_at,
});

function parseJson<T>(s: string, fallback: T): T {
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}

const toWorkspace = (r: WorkspaceRow): Workspace => ({
  id: r.id,
  projectId: r.project_id,
  name: r.name,
  ordinal: r.ordinal,
  worktreePath: r.worktree_path,
  branch: r.branch,
  providerMode: r.provider_mode,
  modelMode: r.model_mode,
  routingEnabled: !!r.routing_enabled,
  claimsEnabled: !!r.claims_enabled,
  layout: parseJson<WorkspaceLayout>(r.layout_json, { columns: 2, focusSessionId: null }),
  createdAt: r.created_at,
});

const toSession = (r: SessionRow): Session => ({
  id: r.id,
  workspaceId: r.workspace_id,
  adapterId: r.adapter_id,
  name: r.name,
  taskTitle: r.task_title,
  ordinal: r.ordinal,
  cwd: r.cwd,
  command: r.command,
  args: parseJson<string[]>(r.args_json, []),
  status: r.status,
  exitCode: r.exit_code,
  resumeRef: r.resume_ref,
  isLead: !!r.is_lead,
  mission: r.mission,
  teamPaused: !!r.team_paused,
  createdAt: r.created_at,
  lastActiveAt: r.last_active_at,
});

export class Repos {
  constructor(private db: DB) {}

  // ---- projects
  listProjects(): Project[] {
    return (this.db.prepare('SELECT * FROM projects ORDER BY sort_order, created_at').all() as ProjectRow[]).map(
      toProject,
    );
  }
  getProject(id: string): Project | undefined {
    const r = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as ProjectRow | undefined;
    return r && toProject(r);
  }
  findProjectByPath(path: string): Project | undefined {
    const r = this.db.prepare('SELECT * FROM projects WHERE path = ?').get(path) as ProjectRow | undefined;
    return r && toProject(r);
  }
  createProject(name: string, path: string): Project {
    const id = randomUUID();
    const order = (this.db.prepare('SELECT COALESCE(MAX(sort_order),-1)+1 AS n FROM projects').get() as { n: number })
      .n;
    this.db
      .prepare('INSERT INTO projects (id,name,path,sort_order,created_at) VALUES (?,?,?,?,?)')
      .run(id, name, path, order, Date.now());
    return this.getProject(id)!;
  }
  updateProject(id: string, patch: { name?: string; blockFreeCloud?: boolean }): void {
    if (patch.name !== undefined) this.db.prepare('UPDATE projects SET name = ? WHERE id = ?').run(patch.name, id);
    if (patch.blockFreeCloud !== undefined)
      this.db.prepare('UPDATE projects SET block_free_cloud = ? WHERE id = ?').run(patch.blockFreeCloud ? 1 : 0, id);
  }
  deleteProject(id: string): void {
    this.db.prepare('DELETE FROM projects WHERE id = ?').run(id);
  }
  getQualityGate(projectId: string): { name: string; command: string; args: string[] }[] {
    const r = this.db.prepare('SELECT quality_gate_json FROM projects WHERE id = ?').get(projectId) as
      { quality_gate_json: string } | undefined;
    return r ? parseJson(r.quality_gate_json, []) : [];
  }
  setQualityGate(projectId: string, steps: { name: string; command: string; args: string[] }[]): void {
    this.db.prepare('UPDATE projects SET quality_gate_json = ? WHERE id = ?').run(JSON.stringify(steps), projectId);
  }

  // ---- workspaces
  listWorkspaces(): Workspace[] {
    return (this.db.prepare('SELECT * FROM workspaces ORDER BY ordinal, created_at').all() as WorkspaceRow[]).map(
      toWorkspace,
    );
  }
  getWorkspace(id: string): Workspace | undefined {
    const r = this.db.prepare('SELECT * FROM workspaces WHERE id = ?').get(id) as WorkspaceRow | undefined;
    return r && toWorkspace(r);
  }
  createWorkspace(projectId: string, name: string): Workspace {
    const id = randomUUID();
    const n = (
      this.db.prepare('SELECT COUNT(*) AS n FROM workspaces WHERE project_id = ?').get(projectId) as { n: number }
    ).n;
    this.db
      .prepare('INSERT INTO workspaces (id,project_id,name,ordinal,created_at) VALUES (?,?,?,?,?)')
      .run(id, projectId, name, n, Date.now());
    return this.getWorkspace(id)!;
  }
  updateWorkspace(
    id: string,
    patch: Partial<
      Pick<
        Workspace,
        | 'name'
        | 'layout'
        | 'providerMode'
        | 'modelMode'
        | 'routingEnabled'
        | 'claimsEnabled'
        | 'worktreePath'
        | 'branch'
      >
    >,
  ): void {
    const map: Record<string, [string, unknown]> = {
      name: ['name', patch.name],
      layout: ['layout_json', patch.layout && JSON.stringify(patch.layout)],
      providerMode: ['provider_mode', patch.providerMode],
      modelMode: ['model_mode', patch.modelMode],
      routingEnabled: [
        'routing_enabled',
        patch.routingEnabled === undefined ? undefined : patch.routingEnabled ? 1 : 0,
      ],
      claimsEnabled: ['claims_enabled', patch.claimsEnabled === undefined ? undefined : patch.claimsEnabled ? 1 : 0],
      worktreePath: ['worktree_path', patch.worktreePath],
      branch: ['branch', patch.branch],
    };
    for (const key of Object.keys(patch)) {
      const m = map[key];
      if (m && m[1] !== undefined) this.db.prepare(`UPDATE workspaces SET ${m[0]} = ? WHERE id = ?`).run(m[1], id);
    }
  }
  deleteWorkspace(id: string): void {
    this.db.prepare('DELETE FROM workspaces WHERE id = ?').run(id);
  }

  // ---- sessions
  listSessions(workspaceId?: string): Session[] {
    const rows = workspaceId
      ? this.db.prepare('SELECT * FROM sessions WHERE workspace_id = ? ORDER BY ordinal').all(workspaceId)
      : this.db.prepare('SELECT * FROM sessions ORDER BY ordinal').all();
    return (rows as SessionRow[]).map(toSession);
  }
  getSession(id: string): Session | undefined {
    const r = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as SessionRow | undefined;
    return r && toSession(r);
  }
  createSession(input: {
    workspaceId: string;
    adapterId: string;
    namePrefix: string;
    taskTitle: string;
    cwd: string;
    command: string | null;
    args: string[];
  }): Session {
    const id = randomUUID();
    const existing = this.listSessions(input.workspaceId);
    const sameAdapter = existing.filter((s) => s.adapterId === input.adapterId).length;
    const name = `${input.namePrefix} ${String(sameAdapter + 1).padStart(2, '0')}`;
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO sessions (id,workspace_id,adapter_id,name,task_title,ordinal,cwd,command,args_json,status,created_at,last_active_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        input.workspaceId,
        input.adapterId,
        name,
        input.taskTitle,
        existing.length,
        input.cwd,
        input.command,
        JSON.stringify(input.args),
        'starting',
        now,
        now,
      );
    return this.getSession(id)!;
  }
  updateSession(
    id: string,
    patch: Partial<
      Pick<
        Session,
        | 'name'
        | 'taskTitle'
        | 'status'
        | 'exitCode'
        | 'resumeRef'
        | 'isLead'
        | 'mission'
        | 'lastActiveAt'
        | 'ordinal'
        | 'cwd'
        | 'teamPaused'
      >
    >,
  ): void {
    const cols: Record<string, string> = {
      name: 'name',
      taskTitle: 'task_title',
      status: 'status',
      exitCode: 'exit_code',
      resumeRef: 'resume_ref',
      isLead: 'is_lead',
      mission: 'mission',
      lastActiveAt: 'last_active_at',
      ordinal: 'ordinal',
      cwd: 'cwd',
      teamPaused: 'team_paused',
    };
    for (const [k, v] of Object.entries(patch)) {
      const col = cols[k];
      if (!col || v === undefined) continue;
      this.db.prepare(`UPDATE sessions SET ${col} = ? WHERE id = ?`).run(typeof v === 'boolean' ? (v ? 1 : 0) : v, id);
    }
  }
  reorderSessions(workspaceId: string, orderedIds: string[]): void {
    const stmt = this.db.prepare('UPDATE sessions SET ordinal = ? WHERE id = ? AND workspace_id = ?');
    this.db.transaction(() => orderedIds.forEach((id, i) => stmt.run(i, id, workspaceId)))();
  }
  deleteSession(id: string): void {
    this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
  }
}
