// Adds project memory, MCP servers and skill permissions to every session's generated config.
import { getDb } from '../db/connection';
import { logger } from '../log/logger';
import { memoryInstructions } from '../memory/memory';
import { buildMcpSpecs, McpStore } from '../mcp/mcp';
import { permissionRules } from '../skills/skills';
import { addLaunchContributor } from './sessions';

const log = logger('agent-context');

addLaunchContributor((ctx) => {
  const root = ctx.workspace.worktreePath ?? ctx.project.path;
  ctx.instructions.push(...memoryInstructions(root));

  try {
    const store = new McpStore(getDb());
    const { specs, env } = buildMcpSpecs(store, store.list(ctx.project.id), root);
    ctx.mcpServers.push(...specs);
    Object.assign(ctx.env, env);
  } catch (err) {
    // e.g. secure storage unavailable: start without the servers that need secrets, but say so.
    log.warn('MCP servers not added', { err: (err as Error).message });
  }

  for (const r of permissionRules(getDb(), ctx.project.id)) {
    ctx.skillPermissions.push({ pattern: r.pattern, permission: r.permission, ...(r.agent ? { agent: r.agent } : {}) });
  }
});
