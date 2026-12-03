import type { ConfirmPreview } from '@shared/types';
import { confirmDialog } from '@/store/dialogs';
import { DiffView } from './DiffView';

/** Show what a destructive action will do (files, diff) and ask for explicit confirmation. */
export function confirmPreview(p: ConfirmPreview, confirmLabel: string): Promise<boolean> {
  return confirmDialog({
    title: p.title,
    danger: true,
    confirmLabel,
    body: (
      <div className="space-y-2">
        <p className="text-fg">{p.summary}</p>
        {p.items.length > 0 && (
          <ul className="max-h-40 overflow-auto rounded bg-bg p-2 font-mono text-[11.5px]">
            {p.items.slice(0, 200).map((i) => (
              <li key={i}>{i}</li>
            ))}
            {p.items.length > 200 && <li>… and {p.items.length - 200} more</li>}
          </ul>
        )}
        {p.diff && (
          <div className="max-h-72 overflow-auto rounded border border-line">
            <DiffView diff={p.diff} />
          </div>
        )}
      </div>
    ),
  });
}
