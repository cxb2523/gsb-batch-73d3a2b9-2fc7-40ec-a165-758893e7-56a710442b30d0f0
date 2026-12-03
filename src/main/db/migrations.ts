// Ordered, append-only schema migrations. Never edit a migration that has shipped; add a new one.
export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const migrations: Migration[] = [
  {
    version: 1,
    name: 'init',
    sql: /* sql */ `
      CREATE TABLE settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL
      );

      CREATE TABLE projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        path TEXT NOT NULL UNIQUE,
        block_free_cloud INTEGER NOT NULL DEFAULT 0,
        quality_gate_json TEXT NOT NULL DEFAULT '[]',
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE workspaces (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        ordinal INTEGER NOT NULL DEFAULT 0,
        worktree_path TEXT,
        branch TEXT,
        provider_mode TEXT NOT NULL DEFAULT 'cloud' CHECK (provider_mode IN ('cloud','local')),
        routing_enabled INTEGER NOT NULL DEFAULT 0,
        layout_json TEXT NOT NULL DEFAULT '{"columns":2,"focusSessionId":null}',
        created_at INTEGER NOT NULL
      );
      CREATE INDEX idx_workspaces_project ON workspaces(project_id);

      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        adapter_id TEXT NOT NULL,
        name TEXT NOT NULL,
        task_title TEXT NOT NULL DEFAULT '',
        ordinal INTEGER NOT NULL DEFAULT 0,
        cwd TEXT NOT NULL,
        command TEXT,
        args_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'exited',
        exit_code INTEGER,
        resume_ref TEXT,
        is_lead INTEGER NOT NULL DEFAULT 0,
        mission TEXT,
        created_at INTEGER NOT NULL,
        last_active_at INTEGER NOT NULL
      );
      CREATE INDEX idx_sessions_workspace ON sessions(workspace_id);
    `,
  },
  {
    version: 2,
    name: 'providers_gateway_usage',
    sql: /* sql */ `
      CREATE TABLE provider_profiles (
        id TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'openai-compatible',
        base_url TEXT NOT NULL,
        models_url TEXT,
        privacy_class TEXT NOT NULL DEFAULT 'paid-cloud' CHECK (privacy_class IN ('free-cloud','paid-cloud','local')),
        rate_limit_json TEXT NOT NULL DEFAULT '{}',
        inject_usage INTEGER NOT NULL DEFAULT 1,
        builtin INTEGER NOT NULL DEFAULT 0,
        help TEXT,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );

      -- API keys encrypted with Electron safeStorage. Never sent to the renderer.
      CREATE TABLE secrets (
        profile_id TEXT PRIMARY KEY REFERENCES provider_profiles(id) ON DELETE CASCADE,
        ciphertext BLOB NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE models (
        provider_id TEXT NOT NULL REFERENCES provider_profiles(id) ON DELETE CASCADE,
        model_id TEXT NOT NULL,
        display_name TEXT,
        is_free INTEGER NOT NULL DEFAULT 0,
        free_override INTEGER,
        pinned INTEGER NOT NULL DEFAULT 0,
        context_length INTEGER,
        fetched_at INTEGER NOT NULL,
        PRIMARY KEY (provider_id, model_id)
      );

      ALTER TABLE workspaces ADD COLUMN model_mode TEXT NOT NULL DEFAULT 'direct' CHECK (model_mode IN ('gateway','direct'));

      CREATE TABLE fallback_entries (
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        position INTEGER NOT NULL,
        provider_id TEXT NOT NULL REFERENCES provider_profiles(id) ON DELETE CASCADE,
        model_id TEXT NOT NULL,
        PRIMARY KEY (workspace_id, position)
      );

      CREATE TABLE routing_rules (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        position INTEGER NOT NULL,
        name TEXT NOT NULL,
        match_json TEXT NOT NULL,
        provider_id TEXT NOT NULL REFERENCES provider_profiles(id) ON DELETE CASCADE,
        model_id TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1
      );

      CREATE TABLE usage_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        session_id TEXT,
        workspace_id TEXT,
        provider_id TEXT NOT NULL,
        model_id TEXT NOT NULL,
        status_code INTEGER NOT NULL,
        latency_ms INTEGER NOT NULL,
        prompt_tokens INTEGER,
        completion_tokens INTEGER,
        error TEXT,
        was_fallback INTEGER NOT NULL DEFAULT 0,
        streamed INTEGER NOT NULL DEFAULT 0,
        rule_name TEXT
      );
      CREATE INDEX idx_usage_ts ON usage_events(ts);
      CREATE INDEX idx_usage_provider_ts ON usage_events(provider_id, ts);
      CREATE INDEX idx_usage_session ON usage_events(session_id);
    `,
  },
  {
    version: 3,
    name: 'file_claims_conflicts',
    sql: /* sql */ `
      ALTER TABLE workspaces ADD COLUMN claims_enabled INTEGER NOT NULL DEFAULT 0;

      -- Which session changed which file (attributed from the file watcher + session activity).
      CREATE TABLE file_touches (
        root TEXT NOT NULL,
        path TEXT NOT NULL,
        session_id TEXT NOT NULL,
        first_ts INTEGER NOT NULL,
        last_ts INTEGER NOT NULL,
        count INTEGER NOT NULL DEFAULT 1,
        certain INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (root, path, session_id)
      );
      CREATE INDEX idx_touches_session ON file_touches(session_id);

      CREATE TABLE conflicts (
        id TEXT PRIMARY KEY,
        root TEXT NOT NULL,
        path TEXT NOT NULL,
        session_ids_json TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('overlap','claim')),
        detected_at INTEGER NOT NULL,
        resolved_at INTEGER
      );
      CREATE INDEX idx_conflicts_open ON conflicts(resolved_at);
    `,
  },
  {
    version: 4,
    name: 'checkpoints',
    sql: /* sql */ `
      CREATE TABLE checkpoints (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        session_id TEXT,
        root TEXT NOT NULL,
        sha TEXT NOT NULL,
        parent_sha TEXT,
        label TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('turn','manual','safety')),
        files INTEGER NOT NULL DEFAULT 0,
        insertions INTEGER NOT NULL DEFAULT 0,
        deletions INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX idx_checkpoints_session ON checkpoints(session_id, created_at);
      CREATE INDEX idx_checkpoints_workspace ON checkpoints(workspace_id, created_at);
    `,
  },
  {
    version: 5,
    name: 'mcp_skills',
    sql: /* sql */ `
      -- project_id NULL = global (all projects).
      CREATE TABLE mcp_servers (
        id TEXT PRIMARY KEY,
        project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        type TEXT NOT NULL CHECK (type IN ('local','remote')),
        command_json TEXT NOT NULL DEFAULT '[]',
        url TEXT,
        env_json TEXT NOT NULL DEFAULT '{}',
        headers_json TEXT NOT NULL DEFAULT '{}',
        secret_keys_json TEXT NOT NULL DEFAULT '[]',
        enabled INTEGER NOT NULL DEFAULT 0,
        preset TEXT,
        created_at INTEGER NOT NULL
      );

      -- Secret env/header values for MCP servers, encrypted with safeStorage.
      CREATE TABLE mcp_secrets (
        server_id TEXT NOT NULL REFERENCES mcp_servers(id) ON DELETE CASCADE,
        key TEXT NOT NULL,
        ciphertext BLOB NOT NULL,
        PRIMARY KEY (server_id, key)
      );

      -- OpenCode skill permissions (allow / ask / deny), global or per project, optionally per agent.
      CREATE TABLE skill_permissions (
        id TEXT PRIMARY KEY,
        project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
        agent TEXT,
        pattern TEXT NOT NULL,
        permission TEXT NOT NULL CHECK (permission IN ('allow','ask','deny')),
        UNIQUE (project_id, agent, pattern)
      );
    `,
  },
  {
    version: 6,
    name: 'agent_teams',
    sql: /* sql */ `
      ALTER TABLE sessions ADD COLUMN team_paused INTEGER NOT NULL DEFAULT 0;

      CREATE TABLE team_messages (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        from_session TEXT,            -- NULL = the user
        to_session TEXT NOT NULL,
        body TEXT NOT NULL,
        depth INTEGER NOT NULL DEFAULT 0,
        task_id TEXT,
        created_at INTEGER NOT NULL,
        delivered_at INTEGER,
        read_at INTEGER
      );
      CREATE INDEX idx_team_messages_ws ON team_messages(workspace_id, created_at);
      CREATE INDEX idx_team_messages_to ON team_messages(to_session, delivered_at);

      CREATE TABLE team_tasks (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        details TEXT NOT NULL DEFAULT '',
        assignee_session TEXT,
        creator_session TEXT,
        status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','in_progress','done')),
        result TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX idx_team_tasks_ws ON team_tasks(workspace_id);
    `,
  },
  {
    version: 7,
    name: 'quality_compare',
    sql: /* sql */ `
      CREATE TABLE quality_runs (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        started_at INTEGER NOT NULL,
        finished_at INTEGER,
        passed INTEGER,
        results_json TEXT NOT NULL DEFAULT '[]'
      );
      CREATE INDEX idx_quality_session ON quality_runs(session_id, started_at);

      CREATE TABLE compare_runs (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        base_workspace_id TEXT NOT NULL,
        prompt TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        applied_entry TEXT
      );

      CREATE TABLE compare_entries (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES compare_runs(id) ON DELETE CASCADE,
        workspace_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        provider_id TEXT,
        model_id TEXT,
        label TEXT NOT NULL
      );
    `,
  },
  {
    version: 8,
    name: 'history_fts',
    sql: /* sql */ `
      -- Full-text index over terminal transcripts (ANSI-stripped chunks).
      CREATE VIRTUAL TABLE transcript_fts USING fts5(
        text,
        session_id UNINDEXED,
        session_name UNINDEXED,
        workspace_id UNINDEXED,
        project_id UNINDEXED,
        ts UNINDEXED,
        tokenize = 'unicode61'
      );
      CREATE TABLE transcript_index_state (
        session_id TEXT PRIMARY KEY,
        indexed_bytes INTEGER NOT NULL DEFAULT 0
      );
    `,
  },
];
