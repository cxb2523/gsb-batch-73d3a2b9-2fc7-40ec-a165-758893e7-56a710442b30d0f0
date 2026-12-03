import { useEffect, useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { useUi, type ViewId } from '@/store/ui';
import { useData } from '@/store/data';
import { useSettings } from '@/store/settings';
import { actions } from '@/store/actions';
import { revealSession } from '@/lib/shortcuts';
import { modKey } from '@/lib/ipc';

interface Command {
  id: string;
  label: string;
  hint?: string;
  group: string;
  run: () => void;
}

/** Subsequence fuzzy match score (higher is better), or -1 when it does not match. */
export function fuzzyScore(query: string, text: string): number {
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  if (!q) return 0;
  if (t.includes(q)) return 100 - t.indexOf(q);
  let ti = 0;
  let score = 0;
  for (const ch of q) {
    const i = t.indexOf(ch, ti);
    if (i < 0) return -1;
    score += i === ti ? 3 : 1;
    ti = i + 1;
  }
  return score;
}

const VIEWS: [ViewId, string][] = [
  ['sessions', 'Sessions'],
  ['team', 'Agent Team'],
  ['files', 'File tree'],
  ['git', 'Git'],
  ['memory', 'Memory'],
  ['skills', 'Skills'],
  ['mcp', 'MCP servers'],
  ['usage', 'Usage'],
  ['history', 'History'],
  ['settings', 'Settings'],
];

export function CommandPalette() {
  const open = useUi((s) => s.paletteOpen);
  const setOpen = useUi((s) => s.setPaletteOpen);
  const { projects, workspaces, sessions } = useData();
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQ('');
      setSel(0);
      setTimeout(() => input.current?.focus(), 0);
    }
  }, [open]);

  const commands = useMemo<Command[]>(() => {
    const ui = useUi.getState();
    const cmds: Command[] = [
      {
        id: 'new-session',
        group: 'Actions',
        label: 'New session',
        hint: `${modKey}+Shift+N`,
        run: () => ui.activeWorkspaceId && (ui.setView('sessions'), ui.setNewSessionOpen(true)),
      },
      { id: 'add-project', group: 'Actions', label: 'Add project folder…', run: () => void actions.addProject() },
      {
        id: 'toggle-sidebar',
        group: 'Actions',
        label: 'Toggle projects sidebar',
        hint: `${modKey}+B`,
        run: () => ui.toggleSidebar(),
      },
      {
        id: 'toggle-theme',
        group: 'Actions',
        label: 'Toggle light / dark theme',
        run: () =>
          void useSettings
            .getState()
            .update({ theme: useSettings.getState().settings.theme === 'dark' ? 'light' : 'dark' }),
      },
      ...VIEWS.map(([id, label]) => ({ id: `view-${id}`, group: 'Go to', label, run: () => ui.setView(id) })),
      ...workspaces.map((w) => ({
        id: `ws-${w.id}`,
        group: 'Workspaces',
        label: `${projects.find((p) => p.id === w.projectId)?.name ?? ''} › ${w.name}`,
        run: () => {
          ui.selectWorkspace(w.projectId, w.id);
          ui.setView('sessions');
        },
      })),
      ...sessions.map((s, i) => ({
        id: `s-${s.id}`,
        group: 'Sessions',
        label: `${s.name}${s.taskTitle ? ` · ${s.taskTitle}` : ''}`,
        hint: s.status,
        run: () => revealSession(s.id),
        i,
      })),
    ];
    if (q.trim().length > 1) {
      cmds.push({
        id: 'search-history',
        group: 'History',
        label: `Search transcripts for “${q.trim()}”`,
        run: () => ui.setView('history'),
      });
    }
    return cmds;
  }, [projects, workspaces, sessions, q]);

  const results = useMemo(
    () =>
      commands
        .map((c) => ({ c, s: fuzzyScore(q, `${c.group} ${c.label}`) }))
        .filter((x) => x.s >= 0)
        .sort((a, b) => b.s - a.s)
        .slice(0, 40)
        .map((x) => x.c),
    [commands, q],
  );

  if (!open) return null;
  const exec = (c?: Command) => {
    if (!c) return;
    setOpen(false);
    c.run();
  };
  return (
    <div className="fixed inset-0 z-50 flex justify-center bg-black/40 pt-[12vh]" onMouseDown={() => setOpen(false)}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        className="flex h-fit max-h-[60vh] w-[560px] flex-col overflow-hidden rounded-lg border border-line-strong bg-panel shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <label className="flex items-center gap-2 border-b border-line px-3">
          <Search size={14} className="text-faint" />
          <input
            ref={input}
            role="combobox"
            aria-label="Command"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={results[sel] ? `cmd-${results[sel]!.id}` : undefined}
            className="w-full bg-transparent py-2.5 text-[13px] outline-none"
            placeholder="Type a command, view, workspace or session…"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setSel(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setOpen(false);
              else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSel(Math.min(sel + 1, results.length - 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSel(Math.max(sel - 1, 0));
              } else if (e.key === 'Enter') exec(results[sel]);
            }}
          />
        </label>
        <ul id="palette-list" role="listbox" className="min-h-0 flex-1 overflow-y-auto py-1">
          {results.map((c, i) => (
            <li
              key={c.id}
              id={`cmd-${c.id}`}
              role="option"
              aria-selected={i === sel}
              onMouseEnter={() => setSel(i)}
              onClick={() => exec(c)}
              className={`flex cursor-pointer items-center gap-2 px-3 py-1.5 text-[12.5px] ${i === sel ? 'bg-accent/15 text-fg' : 'text-muted'}`}
            >
              <span className="w-20 shrink-0 text-[10.5px] text-faint uppercase">{c.group}</span>
              <span className="flex-1 truncate">{c.label}</span>
              {c.hint && <span className="font-mono text-[10.5px] text-faint">{c.hint}</span>}
            </li>
          ))}
          {!results.length && <li className="px-3 py-3 text-[12px] text-faint">No matches.</li>}
        </ul>
      </div>
    </div>
  );
}
