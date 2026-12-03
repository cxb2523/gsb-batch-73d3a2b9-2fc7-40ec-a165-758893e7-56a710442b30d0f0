// IPC for the native chat view of OpenCode sessions.
import { getDb } from '../db/connection';
import { getEngine, recordModelSpeed, recordToolResult, sendToSession } from '../services/sessions';
import { getKv, setKv } from '../services/settings';
import { SPEED_KV, speedKey, toolHealth, type SpeedTable } from '../engine/modelSpeed';
import { handle } from './router';

function engineOf(id: string) {
  const e = getEngine(id);
  if (!e) throw new Error('This session is not running. Start it first.');
  return e;
}

export function registerChatHandlers(): void {
  handle('chat:snapshot', ({ id }) => getEngine(id)?.snapshot() ?? null);
  handle('chat:send', ({ id, text }) => sendToSession(id, text));
  handle('sessions:send', ({ id, text }) => sendToSession(id, text));
  handle('chat:stop', ({ id }) => engineOf(id).stopTurn());
  handle('chat:permission', ({ id, requestId, reply }) => engineOf(id).replyPermission(requestId, reply));
  handle('chat:question', ({ id, requestId, answers }) => engineOf(id).replyQuestion(requestId, answers));
  handle('chat:models', async ({ id }) => {
    const r = await engineOf(id).models();
    const speeds = getKv<SpeedTable>(getDb(), SPEED_KV, {});
    return {
      ...r,
      models: r.models.map((m) => {
        const s = speeds[speedKey(m.providerId, m.id)];
        if (!s) return m;
        return {
          ...m,
          ...(s.n > 0 ? { speedMs: s.ms } : {}),
          toolHealth: toolHealth(s),
          toolCalls: s.tools ?? 0,
          toolErrors: s.bad ?? 0,
        };
      }),
    };
  });
  // Times the free models with a one-line prompt (user-initiated from the model picker).
  handle('chat:measureSpeed', async ({ id }) => {
    const engine = engineOf(id);
    const { models } = await engine.models();
    let measured = 0;
    let failed = 0;
    let limited = false;
    await engine.measureSpeed(
      models.filter((m) => m.free).map((m) => ({ providerID: m.providerId, modelID: m.id })),
      (m, r) => {
        if (r.limited) {
          limited = true;
          return;
        }
        if (r.tool !== 'none') recordToolResult(m.providerID, m.modelID, r.tool === 'malformed');
        // A model that never called the tool is not usable as an agent: count it as malformed.
        if (r.tool === 'none' && r.ms !== null) recordToolResult(m.providerID, m.modelID, true);
        // No answer within the limit: rank it as slow rather than leave it looking untested.
        if (r.timedOut) recordModelSpeed(m.providerID, m.modelID, 60_000);
        if (r.ms === null) failed++;
        else {
          measured++;
          recordModelSpeed(m.providerID, m.modelID, r.ms);
        }
      },
    );
    return { measured, failed, limited };
  });
  handle('chat:agents', ({ id }) => engineOf(id).agents());
  handle('chat:select', ({ id, model, agent }) => {
    engineOf(id).setSelection(model, agent);
    setKv(getDb(), `chat:${id}`, { model, agent });
  });
  handle('chat:new', async ({ id }) => {
    await engineOf(id).newChat();
  });
}
