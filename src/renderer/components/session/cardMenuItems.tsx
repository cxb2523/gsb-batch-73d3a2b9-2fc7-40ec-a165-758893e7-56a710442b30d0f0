// Session card menu items contributed by the git and file-claims features.
import { invoke } from '@/lib/ipc';
import { attempt, confirmDialog, toast } from '@/store/dialogs';
import { useUi } from '@/store/ui';
import { addCardMenuContributor } from './cardMenu';
import { terminalHandles } from '@/lib/terminalBus';
import { useData } from '@/store/data';
import { promptDialog } from '@/store/dialogs';

addCardMenuContributor((s) => {
  const running = !['exited', 'error'].includes(s.status);
  return [
    ...(s.adapterId === 'opencode' && running
      ? [{ label: 'New conversation', onClick: () => void attempt(() => invoke('chat:new', { id: s.id })) }]
      : []),
    {
      label: 'Add selection to memory…',
      onClick: () =>
        void attempt(async () => {
          const text = terminalHandles.get(s.id)?.getSelection() ?? '';
          if (!text.trim()) {
            toast('Select text in the terminal first (drag with the mouse).', 'info');
            return;
          }
          const ws = useData.getState().workspaces.find((w) => w.id === s.workspaceId);
          if (!ws) return;
          const file = await promptDialog({
            title: 'Add to memory',
            label: 'Memory file (AGENTS.md or .agentbase/memory/<name>.md)',
            initial: '.agentbase/memory/notes.md',
          });
          if (!file) return;
          await invoke('memory:append', { projectId: ws.projectId, rel: file.trim(), text, source: s.name });
          toast(`Added to ${file.trim()}`, 'success');
        }),
    },
    s.paused
      ? {
          label: 'Resume (continue process)',
          onClick: () => void attempt(() => invoke('sessions:resume', { id: s.id })),
        }
      : {
          label: 'Pause',
          disabled: !running,
          onClick: () =>
            void attempt(async () => {
              const r = await invoke('sessions:pause', { id: s.id });
              if (r.mode === 'interrupted')
                toast(`${s.name} was interrupted with Ctrl+C (Windows cannot suspend console processes).`, 'info');
            }),
        },
    {
      label: 'Run quality gate',
      onClick: () => void attempt(() => invoke('quality:run', { sessionId: s.id })),
    },
    {
      label: 'Files changed by this session…',
      onClick: () =>
        void attempt(async () => {
          const files = await invoke('claims:sessionFiles', { sessionId: s.id });
          const open = await confirmDialog({
            title: `${s.name}: changed files`,
            confirmLabel: 'Open Git panel',
            body: files.length ? (
              <ul className="max-h-72 overflow-auto font-mono text-[11.5px]">
                {files.map((f) => (
                  <li key={f.path} className="flex justify-between gap-4">
                    <span>{f.path}</span>
                    <span className="text-faint">{new Date(f.lastTs).toLocaleTimeString()}</span>
                  </li>
                ))}
              </ul>
            ) : (
              'No file changes have been attributed to this session yet (or they were committed).'
            ),
          });
          if (open) useUi.getState().setView('git');
        }),
    },
  ];
});
