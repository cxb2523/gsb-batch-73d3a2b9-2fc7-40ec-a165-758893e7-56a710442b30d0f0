export function EmptyState(props: { title: string; body?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
      <div className="text-[13px] font-medium text-fg">{props.title}</div>
      {props.body && <div className="max-w-md text-[12px] text-muted">{props.body}</div>}
      {props.action}
    </div>
  );
}
