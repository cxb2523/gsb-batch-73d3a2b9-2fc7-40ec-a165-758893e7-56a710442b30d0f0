import type { SessionStatus } from '@shared/types';

const COLORS: Record<SessionStatus, string> = {
  starting: 'bg-ok',
  working: 'bg-ok',
  waiting: 'bg-warn',
  idle: 'bg-idle',
  error: 'bg-err',
  exited: 'bg-faint',
};

export const STATUS_LABEL: Record<SessionStatus, string> = {
  starting: 'Starting…',
  working: 'Working…',
  waiting: 'Waiting for you',
  idle: 'Idle',
  error: 'Error',
  exited: 'Exited',
};

export function StatusDot({ status, size = 8 }: { status: SessionStatus; size?: number }) {
  const pulse = status === 'working' || status === 'starting' || status === 'waiting';
  return (
    <span
      role="img"
      aria-label={STATUS_LABEL[status]}
      title={STATUS_LABEL[status]}
      className={`inline-block shrink-0 rounded-full ${COLORS[status]} ${pulse ? 'pulse' : ''}`}
      style={{ width: size, height: size }}
    />
  );
}
