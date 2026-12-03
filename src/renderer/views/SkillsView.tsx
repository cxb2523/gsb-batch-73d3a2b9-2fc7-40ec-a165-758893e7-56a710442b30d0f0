import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Download, FolderOpen, Plus, Save, Sparkles, Trash2 } from 'lucide-react';
import type { SkillInfo, SkillInstallPreview, SkillPermissionValue, SkillScope } from '@shared/types';
import { invoke } from '@/lib/ipc';
import { useUi } from '@/store/ui';
import { useData } from '@/store/data';
import { attempt, confirmDialog, toast } from '@/store/dialogs';
import { WorkspaceHeader } from '@/components/shell/WorkspaceHeader';
import { Button, Modal } from '@/components/Overlays';
import { Badge, Field, inputCls } from '@/components/ui';

const PERM_TONE = { allow: 'ok', ask: 'warn', deny: 'err' } as const;

export function SkillsView() {
  const projectId = useUi((s) => s.activeProjectId) ?? null;
  const project = useData((s) => s.projects.find((p) => p.id === projectId));
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [sel, setSel] = useState<SkillInfo | null>(null);
  const [text, setText] = useState('');
  const [saved, setSaved] = useState('');
  const [installOpen, setInstallOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);

  const load = useCallback(async () => {
    const list = await invoke('skills:scan', { projectId });
    setSkills(list);
    setSel(
      (cur) => list.find((s) => cur && s.name === cur.name && s.scope === cur.scope && s.source === cur.source) ?? null,
    );
  }, [projectId]);
  useEffect(() => void attempt(load), [load]);
  useEffect(() => {
    if (!sel) return;
    void invoke('skills:read', { scope: sel.scope, source: sel.source, name: sel.name, projectId: sel.projectId }).then(
      (t) => {
        setText(t);
        setSaved(t);
      },
    );
  }, [sel]);

  const setPerm = (pattern: string, permission: SkillPermissionValue | null, scope: 'project' | 'global') =>
    attempt(async () => {
      await invoke('skills:setPermission', {
        projectId: scope === 'project' ? projectId : null,
        agent: null,
        pattern,
        permission,
      });
      await load();
    });

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <WorkspaceHeader
        right={
          <div className="flex gap-1.5">
            <Button small onClick={() => setCreateOpen(true)}>
              <Plus size={12} /> New skill
            </Button>
            <Button small variant="primary" onClick={() => setInstallOpen(true)}>
              <Download size={12} /> Install…
            </Button>
          </div>
        }
      />
      <div className="flex min-h-0 flex-1">
        <aside className="w-80 shrink-0 overflow-y-auto border-r border-line p-2">
          <p className="mb-2 px-1 text-[11px] text-faint">
            Found in .opencode/skills, .claude/skills, .agents/skills (project) and ~/.config/opencode/skills,
            ~/.claude/skills, ~/.agents/skills (global). Skills are untrusted instructions: AgentBase never runs their
            scripts.
          </p>
          {skills.length === 0 && <div className="p-3 text-[12px] text-faint">No skills found.</div>}
          {skills.map((s) => (
            <button
              key={`${s.scope}/${s.source}/${s.name}`}
              onClick={() => setSel(s)}
              className={`mb-1 block w-full rounded-md border p-2 text-left ${sel?.dir === s.dir ? 'border-accent bg-accent/5' : 'border-line hover:border-line-strong'}`}
            >
              <div className="flex items-center gap-1.5">
                <Sparkles size={12} className="text-accent" />
                <span className="flex-1 truncate font-mono text-[12px]">{s.name}</span>
                {s.errors.length > 0 && <Badge tone="err">invalid</Badge>}
                {s.flags.length > 0 && <Badge tone="warn">review</Badge>}
                {s.permission && <Badge tone={PERM_TONE[s.permission]}>{s.permission}</Badge>}
              </div>
              <div className="mt-0.5 truncate text-[11px] text-muted">{s.description ?? 'No description'}</div>
              <div className="mt-0.5 text-[10.5px] text-faint">
                {s.scope} · {s.source}
              </div>
            </button>
          ))}
        </aside>
        <section className="flex min-w-0 flex-1 flex-col">
          {!sel ? (
            <div className="p-6 text-[12px] text-faint">Select a skill to inspect, edit or set its permission.</div>
          ) : (
            <>
              <div className="space-y-2 border-b border-line p-3">
                <div className="flex items-center gap-2">
                  <span className="flex-1 font-mono text-[13px] font-semibold">{sel.name}</span>
                  <span className="text-[11.5px] text-muted">Permission:</span>
                  {(['allow', 'ask', 'deny'] as const).map((p) => (
                    <Button
                      key={p}
                      small
                      variant={sel.permission === p ? 'primary' : 'default'}
                      onClick={() => void setPerm(sel.name, p, project ? 'project' : 'global')}
                    >
                      {p}
                    </Button>
                  ))}
                  <Button
                    small
                    variant="ghost"
                    onClick={() => void setPerm(sel.name, null, project ? 'project' : 'global')}
                  >
                    default
                  </Button>
                  <Button
                    small
                    variant="ghost"
                    onClick={async () => {
                      if (
                        await confirmDialog({
                          title: `Move ${sel.name} to the trash?`,
                          body: 'The skill folder goes to your system trash (recoverable).',
                          confirmLabel: 'Move to trash',
                          danger: true,
                        })
                      )
                        await attempt(async () => {
                          await invoke('skills:trash', {
                            scope: sel.scope,
                            source: sel.source,
                            name: sel.name,
                            projectId: sel.projectId,
                          });
                          setSel(null);
                          await load();
                        });
                    }}
                  >
                    <Trash2 size={12} />
                  </Button>
                </div>
                <div className="font-mono text-[11px] text-faint">{sel.dir}</div>
                {[
                  ...sel.errors.map((e) => ['err', e] as const),
                  ...sel.warnings.map((w) => ['warn', w] as const),
                  ...sel.flags.map((f) => ['warn', f] as const),
                ].map(([tone, msg], i) => (
                  <div
                    key={i}
                    className={`flex items-start gap-1.5 text-[11.5px] ${tone === 'err' ? 'text-err' : 'text-warn'}`}
                  >
                    <AlertTriangle size={12} className="mt-0.5 shrink-0" /> {msg}
                  </div>
                ))}
                <div className="text-[11px] text-faint">
                  Permissions map to OpenCode&apos;s <code>allow / ask / deny</code> skill permission for{' '}
                  {project ? `project ${project.name}` : 'all projects'} and apply to newly started sessions.
                </div>
              </div>
              <div className="flex items-center gap-2 border-b border-line px-3 py-1.5">
                <span className="flex-1 font-mono text-[12px]">
                  SKILL.md {text !== saved && <span className="text-warn">●</span>}
                </span>
                <span className="text-[11px] text-faint">{sel.files.length} file(s)</span>
                <Button
                  small
                  variant="primary"
                  disabled={text === saved}
                  onClick={() =>
                    void attempt(async () => {
                      await invoke('skills:write', {
                        scope: sel.scope,
                        source: sel.source,
                        name: sel.name,
                        projectId: sel.projectId,
                        content: text,
                      });
                      setSaved(text);
                      await load();
                    }, 'Saved')
                  }
                >
                  <Save size={12} /> Save
                </Button>
              </div>
              <textarea
                className="selectable min-h-0 flex-1 resize-none bg-bg p-3 font-mono text-[12px] outline-none"
                value={text}
                onChange={(e) => setText(e.target.value)}
                spellCheck={false}
                aria-label="SKILL.md"
              />
            </>
          )}
        </section>
      </div>
      {installOpen && (
        <InstallDialog projectId={projectId} onClose={() => setInstallOpen(false)} onDone={() => void load()} />
      )}
      {createOpen && (
        <CreateDialog projectId={projectId} onClose={() => setCreateOpen(false)} onDone={() => void load()} />
      )}
    </div>
  );
}

function InstallDialog({
  projectId,
  onClose,
  onDone,
}: {
  projectId: string | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const [kind, setKind] = useState<'github' | 'local'>('github');
  const [src, setSrc] = useState('');
  const [scope, setScope] = useState<SkillScope>(projectId ? 'project' : 'global');
  const [preview, setPreview] = useState<SkillInstallPreview | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  const fetchPreview = async () => {
    setBusy(true);
    const p = await attempt(() =>
      invoke('skills:previewInstall', {
        source: kind === 'github' ? { kind, url: src } : { kind, path: src },
        scope,
        projectId,
      }),
    );
    setBusy(false);
    if (p) {
      setPreview(p);
      setPicked(p.skills.filter((s) => !s.exists && !s.errors.length).map((s) => s.name));
    }
  };

  return (
    <Modal title="Install skills" onClose={onClose} width={820}>
      {!preview ? (
        <div className="space-y-3 px-4 py-3">
          <div className="flex gap-4 text-[12px]">
            {(['github', 'local'] as const).map((k) => (
              <label key={k} className="flex items-center gap-1.5">
                <input type="radio" checked={kind === k} onChange={() => setKind(k)} />{' '}
                {k === 'github' ? 'GitHub repository or folder URL' : 'Local folder'}
              </label>
            ))}
          </div>
          <div className="flex gap-2">
            <input
              className={`${inputCls} font-mono`}
              value={src}
              onChange={(e) => setSrc(e.target.value)}
              placeholder={
                kind === 'github'
                  ? 'https://github.com/owner/repo/tree/main/skills/my-skill'
                  : 'C:\\path\\to\\skill-folder'
              }
            />
            {kind === 'local' && (
              <Button
                onClick={async () => {
                  const p = await invoke('dialog:pickFolder');
                  if (p) setSrc(p);
                }}
              >
                <FolderOpen size={12} />
              </Button>
            )}
          </div>
          <Field label="Install to">
            <select className={inputCls} value={scope} onChange={(e) => setScope(e.target.value as SkillScope)}>
              {projectId && <option value="project">This project (.opencode/skills)</option>}
              <option value="global">Global (~/.config/opencode/skills)</option>
            </select>
          </Field>
          <p className="text-[11.5px] text-faint">
            AgentBase downloads into a temporary folder and shows every file read-only before anything is installed. No
            script is ever executed. There is no official OpenCode skills registry; the third-party{' '}
            <code>npx skills</code> CLI is not used because it would run code.
          </p>
          <div className="flex justify-end gap-2">
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="primary" disabled={!src.trim() || busy} onClick={() => void fetchPreview()}>
              {busy ? 'Downloading…' : 'Preview'}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex max-h-[75vh] flex-col">
          <div className="border-b border-line px-4 py-2 text-[12px] text-muted">
            From <code>{preview.origin}</code>. Review every file. Skills are instructions the agent will follow.
          </div>
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
            {preview.skills.map((s) => (
              <div key={s.name} className="rounded-md border border-line">
                <label className="flex items-center gap-2 border-b border-line px-3 py-2">
                  <input
                    type="checkbox"
                    disabled={s.exists || s.errors.length > 0}
                    checked={picked.includes(s.name)}
                    onChange={(e) =>
                      setPicked(e.target.checked ? [...picked, s.name] : picked.filter((x) => x !== s.name))
                    }
                  />
                  <span className="flex-1 font-mono text-[12.5px]">{s.name}</span>
                  {s.exists && <Badge tone="warn">already installed</Badge>}
                  {s.errors.length > 0 && <Badge tone="err">invalid</Badge>}
                  {s.flags.length > 0 && <Badge tone="warn">{s.flags.length} warning(s)</Badge>}
                </label>
                {[...s.errors, ...s.flags].map((f, i) => (
                  <div
                    key={i}
                    className={`flex gap-1.5 px-3 pt-1.5 text-[11.5px] ${i < s.errors.length ? 'text-err' : 'text-warn'}`}
                  >
                    <AlertTriangle size={12} className="mt-0.5 shrink-0" /> {f}
                  </div>
                ))}
                <pre className="selectable m-3 max-h-64 overflow-auto rounded bg-bg p-2 text-[11.5px] whitespace-pre-wrap">
                  {s.skillMd}
                </pre>
                <ul className="px-3 pb-3 text-[11.5px]">
                  {s.files
                    .filter((f) => f.rel !== 'SKILL.md')
                    .map((f) => (
                      <li key={f.rel}>
                        <button
                          className="font-mono text-accent hover:underline"
                          onClick={() => setOpen(open === `${s.name}/${f.rel}` ? null : `${s.name}/${f.rel}`)}
                        >
                          {f.rel}
                        </button>{' '}
                        <span className="text-faint">({Math.ceil(f.size / 1024)} KB)</span>
                        {open === `${s.name}/${f.rel}` && (
                          <pre className="selectable mt-1 max-h-60 overflow-auto rounded bg-bg p-2 whitespace-pre-wrap">
                            {f.preview ?? '(binary or too large to preview)'}
                          </pre>
                        )}
                      </li>
                    ))}
                </ul>
              </div>
            ))}
          </div>
          <div className="flex justify-end gap-2 border-t border-line px-4 py-3">
            <Button onClick={onClose}>Cancel</Button>
            <Button
              variant="primary"
              disabled={!picked.length}
              onClick={async () => {
                const flagged = preview.skills.filter((s) => picked.includes(s.name) && s.flags.length);
                if (
                  flagged.length &&
                  !(await confirmDialog({
                    title: 'Install skills with warnings?',
                    body: `${flagged.map((s) => s.name).join(', ')} contain scripts or risky instructions. AgentBase will never run them, but the agent may ask to.`,
                    confirmLabel: 'Install anyway',
                    danger: true,
                  }))
                )
                  return;
                const names = await attempt(() =>
                  invoke('skills:install', {
                    token: preview.token,
                    stagingId: preview.stagingId,
                    names: picked,
                    scope,
                    projectId,
                  }),
                );
                if (names) {
                  toast(`Installed ${names.join(', ')}`, 'success');
                  onDone();
                  onClose();
                }
              }}
            >
              Install {picked.length || ''} skill{picked.length === 1 ? '' : 's'}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function CreateDialog({
  projectId,
  onClose,
  onDone,
}: {
  projectId: string | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [scope, setScope] = useState<SkillScope>(projectId ? 'project' : 'global');
  const [folders, setFolders] = useState<('scripts' | 'references' | 'assets')[]>(['references']);
  const valid = /^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) && name.length <= 64;
  return (
    <Modal title="New skill" onClose={onClose} width={520}>
      <div className="space-y-3 px-4 py-3">
        <Field label="Name" hint="lowercase letters and digits, single hyphens (also the folder name)">
          <input
            className={`${inputCls} font-mono`}
            value={name}
            onChange={(e) => setName(e.target.value.toLowerCase())}
            placeholder="release-notes"
          />
        </Field>
        <Field label="Description (when should the agent load it?)">
          <textarea
            className={`${inputCls} h-16`}
            value={desc}
            onChange={(e) => setDesc(e.target.value)}
            maxLength={1024}
          />
        </Field>
        <Field label="Location">
          <select className={inputCls} value={scope} onChange={(e) => setScope(e.target.value as SkillScope)}>
            {projectId && <option value="project">This project (.opencode/skills)</option>}
            <option value="global">Global (~/.config/opencode/skills)</option>
          </select>
        </Field>
        <div className="flex gap-4 text-[12px]">
          {(['scripts', 'references', 'assets'] as const).map((f) => (
            <label key={f} className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={folders.includes(f)}
                onChange={(e) => setFolders(e.target.checked ? [...folders, f] : folders.filter((x) => x !== f))}
              />{' '}
              {f}/
            </label>
          ))}
        </div>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!valid || !desc.trim()}
            onClick={async () => {
              const ok = await attempt(async () => {
                await invoke('skills:create', {
                  scope,
                  source: 'opencode',
                  name,
                  projectId: scope === 'project' ? projectId : null,
                  description: desc.trim(),
                  folders,
                });
                return true;
              });
              if (ok) {
                onDone();
                onClose();
              }
            }}
          >
            Create
          </Button>
        </div>
      </div>
    </Modal>
  );
}
