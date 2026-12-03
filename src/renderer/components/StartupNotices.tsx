import { useEffect, useState } from 'react';
import { ShieldAlert, History } from 'lucide-react';
import { invoke, hasBridge } from '@/lib/ipc';
import { useSettings } from '@/store/settings';
import { useData } from '@/store/data';
import { attempt } from '@/store/dialogs';
import { Button, Modal } from './Overlays';

/** First-run privileges warning and the "Resume sessions" offer after a restart. */
export function StartupNotices() {
  const { settings, update } = useSettings();
  const loadedSettings = useSettings((s) => s.loaded);
  const sessions = useData((s) => s.sessions);
  const [resumable, setResumable] = useState<string[]>([]);

  useEffect(() => {
    if (hasBridge)
      void invoke('sessions:resumable')
        .then(setResumable)
        .catch(() => undefined);
  }, []);

  const showWarning = hasBridge && loadedSettings && !settings.firstRunAcknowledged;

  return (
    <>
      {showWarning && (
        <Modal title="Before you start" onClose={() => undefined} width={560}>
          <div className="space-y-3 px-4 py-3 text-[12.5px] text-muted">
            <div className="flex gap-3">
              <ShieldAlert className="shrink-0 text-warn" size={22} />
              <div className="space-y-2">
                <p className="text-fg">
                  Agents run with <b>your user account&apos;s privileges</b>. They can read and change files and run
                  commands wherever you can.
                </p>
                <ul className="list-disc space-y-1 pl-4">
                  <li>
                    Keep the agent&apos;s own approval prompts on (OpenCode asks before risky actions by default).
                  </li>
                  <li>
                    AgentBase never runs anything from model output automatically, and API keys stay out of terminals.
                  </li>
                  <li>Review changes in the Git tab, and use checkpoints to undo agent turns.</li>
                  <li>Free cloud model tiers may use your prompts for training. You can block them per project.</li>
                </ul>
              </div>
            </div>
          </div>
          <div className="flex justify-end border-t border-line px-4 py-3">
            <Button variant="primary" autoFocus onClick={() => void update({ firstRunAcknowledged: true })}>
              I understand
            </Button>
          </div>
        </Modal>
      )}
      {resumable.length > 0 && (
        <div
          role="status"
          className="fixed bottom-4 left-1/2 z-40 flex -translate-x-1/2 items-center gap-3 rounded-lg border border-line-strong bg-elev px-4 py-2.5 shadow-2xl"
        >
          <History size={16} className="text-accent" />
          <span className="text-[12.5px]">
            {resumable.length} session{resumable.length === 1 ? ' was' : 's were'} running when AgentBase closed:{' '}
            <span className="text-muted">
              {resumable
                .map((id) => sessions.find((s) => s.id === id)?.name)
                .filter(Boolean)
                .slice(0, 4)
                .join(', ')}
            </span>
          </span>
          <Button
            small
            variant="primary"
            onClick={() => {
              const ids = resumable;
              setResumable([]);
              void attempt(() => invoke('sessions:resumeAll', { ids, mode: 'resume' }));
            }}
          >
            Resume sessions
          </Button>
          <Button
            small
            variant="ghost"
            onClick={() => {
              setResumable([]);
              void invoke('sessions:resumeAll', { ids: [], mode: 'dismiss' });
            }}
          >
            Dismiss
          </Button>
        </div>
      )}
    </>
  );
}
