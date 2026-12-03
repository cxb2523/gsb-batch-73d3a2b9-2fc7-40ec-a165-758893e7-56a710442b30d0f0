import { Minus, Square, X, BellRing } from 'lucide-react';
import { APP_NAME } from '@shared/config';
import { invoke, isMac } from '@/lib/ipc';
import { useUi } from '@/store/ui';
import { useData } from '@/store/data';
import { revealSession } from '@/lib/shortcuts';
import { Logo } from '../Logo';

export function TitleBar() {
  const sessions = useData((s) => s.sessions);
  const focused = useUi((s) => s.focusedSessionId);
  const waiting = sessions.filter((s) => s.status === 'waiting');
  return (
    <header className="titlebar-glow drag flex h-9 shrink-0 items-center border-b border-line text-muted">
      <div className={`flex items-center gap-2 ${isMac ? 'pl-20' : 'pl-3.5'}`}>
        <Logo size={15} />
        <span className="text-[12.5px] font-medium text-fg">{APP_NAME}</span>
      </div>
      <div className="flex-1" />
      {waiting.length > 0 && (
        <button
          className="no-drag mr-2 flex items-center gap-1.5 rounded-full bg-warn/15 px-2.5 py-0.5 text-[11.5px] font-medium text-warn hover:bg-warn/25"
          onClick={() => {
            const i = waiting.findIndex((s) => s.id === focused);
            revealSession(waiting[(i + 1) % waiting.length]!.id);
          }}
          title="Jump to the next session that is waiting for you"
          aria-label={`${waiting.length} session${waiting.length === 1 ? '' : 's'} waiting for you`}
        >
          <BellRing size={12} /> {waiting.length} waiting
        </button>
      )}
      {!isMac && (
        <div className="no-drag flex">
          <WinButton label="Minimize" onClick={() => void invoke('window:minimize')}>
            <Minus size={14} strokeWidth={1.6} />
          </WinButton>
          <WinButton label="Maximize" onClick={() => void invoke('window:toggleMaximize')}>
            <Square size={11} strokeWidth={1.6} />
          </WinButton>
          <WinButton label="Close" danger onClick={() => void invoke('window:close')}>
            <X size={14} strokeWidth={1.6} />
          </WinButton>
        </div>
      )}
    </header>
  );
}

function WinButton(props: { label: string; danger?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      aria-label={props.label}
      title={props.label}
      onClick={props.onClick}
      className={`flex h-9 w-11 items-center justify-center hover:text-fg ${props.danger ? 'hover:bg-err hover:text-white' : 'hover:bg-elev'}`}
    >
      {props.children}
    </button>
  );
}
