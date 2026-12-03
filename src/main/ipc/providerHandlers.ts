import { getDb } from '../db/connection';
import { gatewayStatus } from '../gateway';
import { describeTest, fetchModels, opencodeModelsFallback } from '../providers/models';
import { Providers } from '../providers/profiles';
import { clearApiKey, getApiKey, setApiKey } from '../providers/secrets';
import { emit, handle } from './router';

const pv = () => new Providers(getDb());

function keyFor(id: string): string | null {
  try {
    return getApiKey(getDb(), id);
  } catch {
    return null;
  }
}

export function registerProviderHandlers(): void {
  handle('providers:list', () => pv().list());
  handle('providers:upsert', (p) => {
    const out = pv().upsert(p);
    emit('data:changed', { reason: 'providers' });
    return out;
  });
  handle('providers:remove', ({ id }) => {
    const p = pv().get(id);
    if (!p) return;
    if (p.builtin) throw new Error('Built-in profiles cannot be removed (you can edit them).');
    pv().remove(id);
    emit('data:changed', { reason: 'providers' });
  });
  handle('providers:setKey', ({ id, key }) => {
    if (!pv().get(id)) throw new Error('Unknown provider');
    setApiKey(getDb(), id, key);
  });
  handle('providers:clearKey', ({ id }) => clearApiKey(getDb(), id));

  handle('providers:test', async ({ id }) => {
    const p = pv().get(id);
    if (!p) throw new Error('Unknown provider');
    return describeTest(await fetchModels(p, keyFor(id)));
  });

  handle('providers:fetchModels', async ({ id }) => {
    const p = pv().get(id);
    if (!p) throw new Error('Unknown provider');
    const r = await fetchModels(p, keyFor(id));
    let list = r.models;
    let source: 'endpoint' | 'opencode-cli' = 'endpoint';
    if (!list.length && id === 'opencode') {
      list = await opencodeModelsFallback();
      source = 'opencode-cli';
    }
    if (list.length) pv().replaceModels(id, list);
    return { models: pv().models(id), source, test: describeTest(r) };
  });

  handle('models:list', (req) => pv().models(req?.providerId));
  handle('models:setFlags', ({ providerId, modelId, pinned, free }) =>
    pv().setModelFlags(providerId, modelId, { pinned, free }),
  );
  handle('chain:get', ({ workspaceId }) => pv().chain(workspaceId));
  handle('chain:set', ({ workspaceId, entries }) => {
    pv().setChain(workspaceId, entries);
    emit('data:changed', { reason: 'chain' });
  });
  handle('gateway:status', () => gatewayStatus());
}
