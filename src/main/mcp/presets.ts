// MCP server presets. Verified 2026-11-30 against the maintainers' READMEs and the npm registry.
// Nothing here runs automatically: adding a preset only stores the entry (disabled); the user
// reviews the exact command/env first, and enables it explicitly.
import type { McpPreset } from '@shared/types';

export const MCP_PRESETS: McpPreset[] = [
  {
    id: 'filesystem',
    label: 'Filesystem',
    description: 'Read/write files inside the directories you list (official reference server).',
    type: 'local',
    command: ['npx', '-y', '@modelcontextprotocol/server-filesystem', '{project}'],
    env: [],
    notes:
      '{project} is replaced with the project folder. Add more allowed directories as extra arguments. Runs via npx, which downloads the package on first use.',
    source: 'https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem',
  },
  {
    id: 'github-remote',
    label: 'GitHub (remote, official)',
    description: "GitHub's hosted MCP server. No local process.",
    type: 'remote',
    command: [],
    url: 'https://api.githubcopilot.com/mcp/',
    env: [],
    headers: [{ name: 'Authorization', description: 'Bearer <GitHub personal access token>', secret: true }],
    notes:
      'The older @modelcontextprotocol/server-github package is archived and unmaintained; this is its replacement.',
    source: 'https://github.com/github/github-mcp-server',
  },
  {
    id: 'github-docker',
    label: 'GitHub (local, Docker)',
    description: 'github/github-mcp-server in Docker.',
    type: 'local',
    command: ['docker', 'run', '-i', '--rm', '-e', 'GITHUB_PERSONAL_ACCESS_TOKEN', 'ghcr.io/github/github-mcp-server'],
    env: [
      {
        name: 'GITHUB_PERSONAL_ACCESS_TOKEN',
        description: 'GitHub personal access token',
        secret: true,
        required: true,
      },
    ],
    notes: 'Requires Docker. Optional: GITHUB_TOOLSETS (e.g. "repos,issues,pull_requests") to limit tools.',
    source: 'https://github.com/github/github-mcp-server',
  },
  {
    id: 'playwright',
    label: 'Playwright (browser automation)',
    description: "Microsoft's Playwright MCP server: lets the agent drive a browser.",
    type: 'local',
    command: ['npx', '-y', '@playwright/mcp@latest', '--headless', '--isolated'],
    env: [],
    notes: 'Remove --headless to watch the browser. --isolated uses an in-memory profile (no saved logins).',
    source: 'https://github.com/microsoft/playwright-mcp',
  },
  {
    id: 'postgres',
    label: 'Postgres (Postgres MCP Pro, read-only)',
    description: 'Community-maintained Postgres server in restricted (read-only) mode.',
    type: 'local',
    command: ['uvx', 'postgres-mcp', '--access-mode=restricted'],
    env: [
      {
        name: 'DATABASE_URI',
        description: 'postgresql://user:password@host:5432/dbname',
        secret: true,
        required: true,
      },
    ],
    notes:
      'Requires uv (uvx). The official @modelcontextprotocol/server-postgres is archived/deprecated with no official successor; this is a community project (crystaldba/postgres-mcp). Use a read-only database user.',
    source: 'https://github.com/crystaldba/postgres-mcp',
  },
];
