import { CheckCircle2, Loader2, Send, XCircle } from 'lucide-react';
import type { Session } from '@shared/types';
import { invoke } from '@/lib/ipc';
import { useQuality } from '@/store/quality';
import { attempt, confirmDialog } from '@/store/dialogs';

/** Footer chip: "Ready for review" only when the project's quality gate passed. */
export function QualityBadge({ session }: { session: Session }) {
  const run = useQuality((s) => s.bySession[session.id]);
  if (!run) return null;
  if (!run.finishedAt)
    return (
      <span className="flex items-center gap-1 text-[11px] text-muted">
        <Loader2 size={11} className="animate-spin" /> Quality gate running…
      </span>
    );
  if (run.passed)
    return (
      <span
        className="flex items-center gap-1 text-[11px] text-ok"
        title={run.results.map((r) => `${r.name} ✓`).join(' · ')}
      >
        <CheckCircle2 size={11} /> Ready for review
      </span>
    );
  const failed = run.results.find((r) => r.code !== 0);
  return (
    <span className="flex items-center gap-1.5 text-[11px] text-err">
      <XCircle size={11} /> Gate failed: {failed?.name}
      <button
        className="flex items-center gap-1 rounded bg-err/15 px-1.5 py-px text-err hover:bg-err/25"
        onClick={async () => {
          const report = await invoke('quality:report', { runId: run.id });
          const ok = await confirmDialog({
            title: `Send the failure to ${session.name}?`,
            confirmLabel: 'Send to agent',
            body: (
              <pre className="max-h-72 overflow-auto rounded bg-bg p-2 text-[11px] whitespace-pre-wrap text-fg">
                {report}
              </pre>
            ),
          });
          if (!ok) return;
          await attempt(() =>
            invoke('sessions:send', {
              id: session.id,
              text: session.adapterId === 'opencode' ? report : report.replace(/\r?\n/g, ' ⏎ '),
            }),
          );
        }}
      >
        <Send size={10} /> Send to agent
      </button>
    </span>
  );
}
