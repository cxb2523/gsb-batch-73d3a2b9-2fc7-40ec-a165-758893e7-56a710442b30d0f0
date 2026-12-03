// Two-step confirmation for destructive actions: a preview returns a short-lived token bound to
// exactly what was previewed; the action only runs when that token is presented back.
import { randomBytes } from 'node:crypto';

interface Pending {
  action: string;
  payload: string;
  expires: number;
}

const pending = new Map<string, Pending>();
const TTL = 2 * 60_000;

export function issueConfirm(action: string, payload: unknown): string {
  const now = Date.now();
  for (const [k, v] of pending) if (v.expires < now) pending.delete(k);
  const token = randomBytes(16).toString('hex');
  pending.set(token, { action, payload: JSON.stringify(payload), expires: now + TTL });
  return token;
}

/** Consumes the token; throws unless it matches the same action and payload and has not expired. */
export function consumeConfirm(token: string, action: string, payload: unknown): void {
  const p = pending.get(token);
  pending.delete(token);
  if (!p || p.expires < Date.now()) throw new Error('Confirmation expired. Preview the action again.');
  if (p.action !== action || p.payload !== JSON.stringify(payload)) {
    throw new Error('Confirmation does not match this action. Preview it again.');
  }
}
