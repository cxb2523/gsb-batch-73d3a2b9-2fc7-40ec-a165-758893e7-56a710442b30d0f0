import { useCallback, useEffect, useState } from 'react';
import { HeartPulse, KeyRound, Plug, Plus, Trash2 } from 'lucide-react';
import type { McpPreset, McpServer } from '@shared/types';
import { invoke } from '@/lib/ipc';
import { useUi } from '@/store/ui';
import { useData } from '@/store/data';
import { attempt, confirmDialog, promptDialog, toast } from '@/store/dialogs';
import { WorkspaceHeader } from '@/components/shell/WorkspaceHeader';
import { Button } from '@/components/Overlays';
import { Badge, Section } from '@/components/ui';

export function McpView() {
  const projectId = useUi((s) => s.activeProjectId);
  const project = useData((s) => s.projects.find((p) => p.id === projectId));
  const [servers, setServers] = useState<McpServer[]>([]);
  const [presets, setPresets] = useState<McpPreset[]>([]);
  const [health, setHealth] = useState<Record<string, { ok: boolean; message: string; tools: string[] }>>({});

  const load = useCallback(async () => {
    setServers(await invoke('mcp:list', { projectId: projectId ?? null }));
  }, [projectId]);
  useEffect(() => {
    void attempt(load);
    void invoke('mcp:presets').then(setPresets);
  }, [load]);

  const addPreset = async (p: McpPreset) => {
    const scope = project ? 'this project' : 'all projects';
    const ok = await confirmDialog({
      title: `Add ${p.label}?`,
      confirmLabel: 'Add (disabled)',
      body: (
        <div className="space-y-2">
          <p>{p.description}</p>
          {p.type === 'local' ? (
            <>
              <p>Command that agents will start when this server is enabled:</p>
              <pre className="overflow-x-auto rounded bg-bg p-2 font-mono text-[11.5px] text-fg">
                {p.command.join(' ')}
              </pre>
            </>
          ) : (
            <p>
              Remote URL: <code>{p.url}</code>
            </p>
          )}
          {[...p.env, ...(p.headers ?? [])].length > 0 && (
            <>
              <p>Required values (stored encrypted, never written to config files):</p>
              <ul className="list-disc pl-5 font-mono text-[11.5px]">
                {p.env.map((e) => (
                  <li key={e.name}>
                    {e.name}: {e.description}
                  </li>
                ))}
                {p.headers?.map((h) => (
                  <li key={h.name}>
                    header {h.name}: {h.description}
                  </li>
                ))}
              </ul>
            </>
          )}
          <p className="text-faint">{p.notes}</p>
          <p className="text-faint">
            Added for {scope}, <b>disabled</b>. Nothing runs until you enable it. Source: {p.source}
          </p>
        </div>
      ),
    });
    if (!ok) return;
    await attempt(async () => {
      await invoke('mcp:upsert', {
        projectId: projectId ?? null,
        name: p.id,
        type: p.type,
        command: p.command,
        url: p.url ?? null,
        env: {},
        headers: {},
        secretKeys: [
          ...p.env.filter((e) => e.secret).map((e) => `env:${e.name}`),
          ...(p.headers ?? []).filter((h) => h.secret).map((h) => `header:${h.name}`),
        ],
        enabled: false,
        preset: p.id,
      });
      await load();
    }, `${p.label} added (disabled)`);
  };

  const addCustom = async () => {
    const line = await promptDialog({
      title: 'Add a local MCP server',
      label: 'Command and arguments (no shell)',
      placeholder: 'npx -y some-mcp-server --flag',
    });
    if (!line?.trim()) return;
    const name = await promptDialog({ title: 'Server name', placeholder: 'my-server' });
    if (!name?.trim()) return;
    const { splitArgs } = await import('@/components/session/NewSessionDialog');
    await attempt(async () => {
      await invoke('mcp:upsert', {
        projectId: projectId ?? null,
        name: name.trim(),
        type: 'local',
        command: splitArgs(line),
        url: null,
        env: {},
        headers: {},
        secretKeys: [],
        enabled: false,
        preset: null,
      });
      await load();
    });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <WorkspaceHeader />
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        <p className="max-w-3xl text-[12px] text-muted">
          Enabled servers are written into every new session&apos;s generated agent config (
          {project ? `global + ${project.name}` : 'global'}). Secrets are encrypted and only passed to the agent process
          as environment variables. Restart sessions to apply changes. The built-in <code>agentbase</code> server (agent
          teams) is always added.
        </p>
        <Section
          title="Configured servers"
          actions={
            <Button small onClick={() => void addCustom()}>
              <Plus size={12} /> Custom
            </Button>
          }
        >
          {servers.length === 0 && (
            <div className="text-[12px] text-faint">No MCP servers yet. Add a preset below.</div>
          )}
          <div className="space-y-2">
            {servers.map((s) => {
              const missing = s.secretKeys.filter((k) => !s.secretsSet.includes(k));
              const h = health[s.id];
              return (
                <div key={s.id} className="rounded-md border border-line bg-bg p-2.5">
                  <div className="flex items-center gap-2">
                    <Plug size={13} className="text-muted" />
                    <span className="font-mono text-[12.5px] font-medium">{s.name}</span>
                    <Badge>{s.projectId ? 'project' : 'global'}</Badge>
                    <Badge tone={s.enabled ? 'ok' : 'muted'}>{s.enabled ? 'enabled' : 'disabled'}</Badge>
                    {missing.length > 0 && (
                      <Badge tone="warn">
                        needs {missing.length} secret{missing.length === 1 ? '' : 's'}
                      </Badge>
                    )}
                    {h && (
                      <Badge tone={h.ok ? 'ok' : 'err'}>
                        {h.ok ? `healthy · ${h.tools.length} tools` : 'unhealthy'}
                      </Badge>
                    )}
                    <span className="flex-1" />
                    {s.secretKeys.map((k) => (
                      <Button
                        key={k}
                        small
                        variant="ghost"
                        onClick={async () => {
                          const v = await promptDialog({
                            title: `${s.name}: ${k.replace(/^(env|header):/, '')}`,
                            label: 'Value is encrypted and never shown again.',
                            placeholder: k.startsWith('header:Authorization') ? 'Bearer …' : '',
                          });
                          if (v?.trim())
                            await attempt(async () => {
                              await invoke('mcp:setSecret', { id: s.id, key: k, value: v.trim() });
                              await load();
                            }, 'Secret saved');
                        }}
                      >
                        <KeyRound size={12} /> {k.replace(/^(env|header):/, '')}
                        {s.secretsSet.includes(k) ? ' ✓' : ''}
                      </Button>
                    ))}
                    <Button
                      small
                      onClick={async () => {
                        const ok = await confirmDialog({
                          title: `Run a health check for ${s.name}?`,
                          confirmLabel: 'Run check',
                          body:
                            s.type === 'local' ? (
                              <>
                                This starts the server once to list its tools, then stops it:
                                <pre className="mt-2 overflow-x-auto rounded bg-bg p-2 font-mono text-[11.5px] text-fg">
                                  {s.command.join(' ')}
                                </pre>
                              </>
                            ) : (
                              <>This connects to {s.url} with the stored headers.</>
                            ),
                        });
                        if (!ok) return;
                        toast('Checking…', 'info', 2000);
                        const r = await attempt(() => invoke('mcp:check', { id: s.id, projectId: projectId ?? null }));
                        if (r) setHealth({ ...health, [s.id]: r });
                        if (r && !r.ok) toast(r.message, 'error', 9000);
                      }}
                    >
                      <HeartPulse size={12} /> Check
                    </Button>
                    <label className="flex items-center gap-1 text-[12px]">
                      <input
                        type="checkbox"
                        checked={s.enabled}
                        onChange={(e) =>
                          void attempt(async () => {
                            await invoke('mcp:toggle', { id: s.id, enabled: e.target.checked });
                            await load();
                          })
                        }
                      />{' '}
                      enabled
                    </label>
                    <button
                      aria-label={`Remove ${s.name}`}
                      className="rounded p-1 text-faint hover:text-err"
                      onClick={async () => {
                        if (await confirmDialog({ title: `Remove ${s.name}?`, confirmLabel: 'Remove', danger: true }))
                          await attempt(async () => {
                            await invoke('mcp:remove', { id: s.id });
                            await load();
                          });
                      }}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                  <div className="mt-1 truncate font-mono text-[11px] text-faint">
                    {s.type === 'local' ? s.command.join(' ') : s.url}
                  </div>
                  {h?.tools.length ? (
                    <div className="mt-1 text-[11px] text-faint">Tools: {h.tools.slice(0, 20).join(', ')}</div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </Section>
        <Section title="Presets">
          <div className="grid grid-cols-2 gap-2 xl:grid-cols-3">
            {presets.map((p) => (
              <button
                key={p.id}
                onClick={() => void addPreset(p)}
                className="rounded-md border border-line bg-bg p-2.5 text-left hover:border-accent"
              >
                <div className="flex items-center gap-2 text-[12.5px] font-medium">
                  {p.label} <Badge>{p.type}</Badge>
                </div>
                <div className="mt-1 text-[11.5px] text-muted">{p.description}</div>
                <div className="mt-1 truncate font-mono text-[10.5px] text-faint">
                  {p.type === 'local' ? p.command.join(' ') : p.url}
                </div>
              </button>
            ))}
          </div>
        </Section>
      </div>
    </div>
  );
}
