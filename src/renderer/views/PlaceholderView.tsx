import type { ViewId } from '@/store/ui';
import { WorkspaceHeader } from '@/components/shell/WorkspaceHeader';
import { EmptyState } from '@/components/EmptyState';

/** Fallback for a view id that has no registered view. */
export function PlaceholderView({ view }: { view: ViewId }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <WorkspaceHeader />
      <EmptyState title={`${view[0]!.toUpperCase()}${view.slice(1)}`} body="This view is not available." />
    </div>
  );
}
