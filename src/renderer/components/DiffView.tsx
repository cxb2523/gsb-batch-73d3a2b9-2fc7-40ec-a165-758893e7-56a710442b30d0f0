import { useMemo } from 'react';
import { html as diffHtml } from 'diff2html';
import 'diff2html/bundles/css/diff2html.min.css';
import { useSettings } from '@/store/settings';

/** Renders a unified diff. diff2html escapes all file content before producing HTML. */
export function DiffView({ diff, mode = 'line-by-line' }: { diff: string; mode?: 'line-by-line' | 'side-by-side' }) {
  const theme = useSettings((s) => s.settings.theme);
  const out = useMemo(
    () =>
      diff.trim()
        ? diffHtml(diff, {
            drawFileList: false,
            matching: 'lines',
            outputFormat: mode,
            colorScheme: theme === 'dark' ? ('dark' as never) : ('light' as never),
          })
        : '',
    [diff, mode, theme],
  );
  if (!out) return <div className="p-4 text-[12px] text-faint">No changes.</div>;
  return <div className="agentbase-diff selectable text-[12px]" dangerouslySetInnerHTML={{ __html: out }} />;
}
