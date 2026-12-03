import { useCallback, useEffect, useState } from 'react';
import Markdown from 'react-markdown';
import { Brain, Eye, FilePlus2, Pencil, Save, Trash2 } from 'lucide-react';
import type { MemoryFile } from '@shared/types';
import { invoke } from '@/lib/ipc';
import { useUi } from '@/store/ui';
import { useData } from '@/store/data';
import { attempt, confirmDialog, promptDialog } from '@/store/dialogs';
import { EmptyState } from '@/components/EmptyState';
import { Button } from '@/components/Overlays';

export function MemoryView() {
  const projectId = useUi((s) => s.activeProjectId);
  const project = useData((s) => s.projects.find((p) => p.id === projectId));
  const [files, setFiles] = useState<MemoryFile[]>([]);
  const [sel, setSel] = useState('AGENTS.md');
  const [content, setContent] = useState('');
  const [saved, setSaved] = useState('');
  const [preview, setPreview] = useState(false);

  const load = useCallback(async () => {
    if (!projectId) return;
    setFiles(await invoke('memory:list', { projectId }));
  }, [projectId]);
  useEffect(() => void attempt(load), [load]);
  useEffect(() => {
    if (!projectId) return;
    void invoke('memory:read', { projectId, rel: sel }).then((t) => {
      setContent(t);
      setSaved(t);
    });
  }, [projectId, sel]);

  if (!project) return <EmptyState title="Select a project" body="Memory files belong to a project." />;
  const dirty = content !== saved;
  const save = () =>
    attempt(async () => {
      await invoke('memory:write', { projectId: project.id, rel: sel, content });
      setSaved(content);
      await load();
    }, 'Saved');

  return (
    <div className="flex min-h-0 flex-1">
      <aside className="flex w-64 shrink-0 flex-col border-r border-line bg-panel">
        <div className="flex items-center gap-2 border-b border-line px-3 py-2">
          <Brain size={14} className="text-accent" />
          <span className="flex-1 truncate text-[12.5px] font-semibold">Memory · {project.name}</span>
          <button
            aria-label="New memory file"
            title="New memory file"
            className="rounded p-1 text-muted hover:text-fg"
            onClick={async () => {
              const name = await promptDialog({ title: 'New memory file', placeholder: 'architecture-notes' });
              if (!name?.trim()) return;
              const rel = await attempt(() => invoke('memory:create', { projectId: project.id, name: name.trim() }));
              if (rel) {
                await load();
                setSel(rel);
              }
            }}
          >
            <FilePlus2 size={14} />
          </button>
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto p-1">
          {files.map((f) => (
            <li key={f.rel}>
              <button
                onClick={async () => {
                  if (
                    dirty &&
                    !(await confirmDialog({ title: 'Discard unsaved edits?', confirmLabel: 'Discard', danger: true }))
                  )
                    return;
                  setSel(f.rel);
                }}
                className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[12px] ${sel === f.rel ? 'bg-elev text-fg' : 'text-muted hover:bg-elev'}`}
              >
                <span className="flex-1 truncate font-mono">{f.name}</span>
                {!f.exists && <span className="text-[10.5px] text-faint">new</span>}
              </button>
            </li>
          ))}
        </ul>
        <p className="border-t border-line p-3 text-[11px] leading-relaxed text-faint">
          Plain files on disk: <code>AGENTS.md</code> (read natively by OpenCode) and{' '}
          <code>.agentbase/memory/*.md</code> (added to every session&apos;s instructions). Select terminal text and use
          “Add selection to memory” on a session card.
        </p>
      </aside>
      <section className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b border-line bg-panel px-3 py-1.5">
          <span className="flex-1 truncate font-mono text-[12px]">
            {sel} {dirty && <span className="text-warn">●</span>}
          </span>
          <Button small variant="ghost" onClick={() => setPreview(!preview)}>
            {preview ? <Pencil size={12} /> : <Eye size={12} />} {preview ? 'Edit' : 'Preview'}
          </Button>
          {sel !== 'AGENTS.md' && (
            <Button
              small
              variant="ghost"
              onClick={async () => {
                if (
                  await confirmDialog({
                    title: `Move ${sel} to the trash?`,
                    body: 'You can restore it from your system trash.',
                    confirmLabel: 'Move to trash',
                    danger: true,
                  })
                ) {
                  await attempt(() => invoke('memory:trash', { projectId: project.id, rel: sel }));
                  setSel('AGENTS.md');
                  await load();
                }
              }}
            >
              <Trash2 size={12} /> Trash
            </Button>
          )}
          <Button small variant="primary" disabled={!dirty} onClick={() => void save()}>
            <Save size={12} /> Save
          </Button>
        </div>
        {preview ? (
          <article className="selectable prose-ab min-h-0 flex-1 overflow-y-auto px-6 py-4 text-[13px] leading-relaxed">
            <Markdown>{content || '_Empty_'}</Markdown>
          </article>
        ) : (
          <textarea
            className="selectable min-h-0 flex-1 resize-none bg-bg px-4 py-3 font-mono text-[12.5px] leading-relaxed outline-none"
            value={content}
            spellCheck={false}
            aria-label={`Edit ${sel}`}
            onChange={(e) => setContent(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 's') {
                e.preventDefault();
                void save();
              }
            }}
            placeholder={sel === 'AGENTS.md' ? '# Project rules for agents\n\n- Build with …\n- Never …' : ''}
          />
        )}
      </section>
    </div>
  );
}
