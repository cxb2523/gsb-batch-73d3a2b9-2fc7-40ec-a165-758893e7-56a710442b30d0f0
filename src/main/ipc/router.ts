import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron';
import {
  invokeContract,
  type EventMap,
  type EventName,
  type InvokeChannel,
  type InvokeReqParsed,
  type InvokeRes,
  type IpcResult,
} from '@shared/ipc/contract';
import { logger } from '../log/logger';

const log = logger('ipc');

type Handler<C extends InvokeChannel> = (
  req: InvokeReqParsed<C>,
  event: IpcMainInvokeEvent,
) => Promise<InvokeRes<C>> | InvokeRes<C>;

let trustedOrigin: (url: string) => boolean = () => false;

/** Only frames that loaded our own renderer may call into main. */
export function setTrustedOrigin(fn: (url: string) => boolean): void {
  trustedOrigin = fn;
}

export function handle<C extends InvokeChannel>(channel: C, fn: Handler<C>): void {
  const schema = invokeContract[channel].req;
  ipcMain.handle(channel, async (event, raw): Promise<IpcResult<InvokeRes<C>>> => {
    const url = event.senderFrame?.url ?? '';
    if (!trustedOrigin(url)) {
      log.warn('Rejected IPC from untrusted frame', { channel, url });
      return { ok: false, error: 'Untrusted sender' };
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      log.warn('Invalid IPC payload', { channel, issues: parsed.error.issues.slice(0, 5) });
      return { ok: false, error: `Invalid payload for ${channel}: ${parsed.error.issues[0]?.message ?? ''}` };
    }
    try {
      const data = await fn(parsed.data as InvokeReqParsed<C>, event);
      return { ok: true, data };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log.error(`Handler failed: ${channel}`, err);
      return { ok: false, error: message };
    }
  });
}

export function emit<E extends EventName>(event: E, payload: EventMap[E]): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(event, payload);
  }
}
