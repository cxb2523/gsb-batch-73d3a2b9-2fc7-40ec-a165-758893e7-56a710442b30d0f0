// IPC for project memory, MCP servers and skills.
import { shell } from 'electron';
import { existsSync } from 'node:fs';
import { getDb } from '../db/connection';
import { Repos } from '../db/repos';
import { appendMemory, createMemory, listMemory, readMemory, trashMemory, writeMemory } from '../memory/memory';
import { checkServer, McpStore } from '../mcp/mcp';
import { MCP_PRESETS } from '../mcp/presets';
import * as S from '../skills/skills';
import { handle } from './router';

function projectPath(projectId: string | null | undefined): string | null {
  if (!projectId) return null;
  const p = new Repos(getDb()).getProject(projectId);
  if (!p) throw new Error('Project not found');
  return p.path;
}
const requireProject = (id: string) => projectPath(id)!;
const mcp = () => new McpStore(getDb());

export function registerContextHandlers(): void {
  handle('memory:list', ({ projectId }) => listMemory(requireProject(projectId)));
  handle('memory:read', ({ projectId, rel }) => readMemory(requireProject(projectId), rel));
  handle('memory:write', ({ projectId, rel, content }) => writeMemory(requireProject(projectId), rel, content));
  handle('memory:create', ({ projectId, name }) => createMemory(requireProject(projectId), name));
  handle('memory:append', ({ projectId, rel, text, source }) =>
    appendMemory(requireProject(projectId), rel, text, source),
  );
  handle('memory:trash', ({ projectId, rel }) => trashMemory(requireProject(projectId), rel));

  handle('mcp:list', ({ projectId }) => mcp().list(projectId ?? null));
  handle('mcp:presets', () => MCP_PRESETS);
  handle('mcp:upsert', (s) => mcp().upsert(s));
  handle('mcp:remove', ({ id }) => mcp().remove(id));
  handle('mcp:toggle', ({ id, enabled }) => mcp().setEnabled(id, enabled));
  handle('mcp:setSecret', ({ id, key, value }) => mcp().setSecret(id, key, value));
  handle('mcp:check', async ({ id, projectId }) => {
    const store = mcp();
    const s = store.get(id);
    if (!s) throw new Error('Unknown server');
    return checkServer(store, s, projectPath(projectId) ?? process.cwd());
  });

  handle('skills:scan', ({ projectId }) => S.scanSkills(getDb(), projectId, projectPath(projectId)));
  handle('skills:read', (ref) => S.readSkill(ref, projectPath(ref.projectId)));
  handle('skills:write', ({ content, ...ref }) => S.writeSkill(ref, projectPath(ref.projectId), content));
  handle('skills:create', ({ description, folders, ...ref }) =>
    S.createSkill(ref, projectPath(ref.projectId), { description, folders }),
  );
  handle('skills:previewInstall', ({ source, scope, projectId }) =>
    S.previewInstall(source, S.targetRootFor(scope, projectPath(projectId))),
  );
  handle('skills:install', ({ token, stagingId, names, scope, projectId }) =>
    S.install(token, stagingId, names, S.targetRootFor(scope, projectPath(projectId))),
  );
  handle('skills:permissions', ({ projectId }) => S.permissionRules(getDb(), projectId));
  handle('skills:setPermission', (rule) => S.setPermission(getDb(), rule));
  handle('skills:trash', async (ref) => {
    const dir = S.skillDir(ref, projectPath(ref.projectId));
    if (!existsSync(dir)) throw new Error('Skill not found');
    await shell.trashItem(dir); // recoverable from the OS trash
  });
}
