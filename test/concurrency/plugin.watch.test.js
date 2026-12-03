/**
 * Plugin-side HMR watch registration tests (acceptance check A5).
 *
 * Exercises the actual `vite-plugin-glsl` transform hook with a mock
 * Vite plugin context and asserts that `addWatchFile` is called only
 * with the files of THIS transform's dependency graph:
 *  - concurrent transforms of two entries sharing one chunk never
 *    register each other's dependencies;
 *  - repeated transforms of the same entry do not keep stale files;
 *  - watch is skipped when `watch: false` or in production mode;
 *  - a failing onComplete does not leak state into the next transform.
 *
 * The plugin imports `vite` for its transform backends, so this file
 * skips itself when dependencies are not installed.
 *
 * Run with: node --test test/concurrency/plugin.watch.test.js
 */
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = (...parts) => join(here, ...parts);
const read = (path) => readFileSync(path, 'utf8');
const posix = (path) => path.split('\\').join('/');

const entryA = fixture('entry-a.frag');
const entryB = fixture('entry-b.frag');
const sharedChunk = fixture('shared', 'shared.chunk.glsl');
const sharedDep = fixture('shared', 'shared-dep.glsl');
const aOnlyChunk = fixture('shared', 'a-only.glsl');
const bOnlyChunk = fixture('shared', 'b-only.glsl');

const watchSetA = [posix(sharedChunk), posix(sharedDep), posix(aOnlyChunk)].sort();
const watchSetB = [posix(sharedChunk), posix(sharedDep), posix(bOnlyChunk)].sort();

let createPlugin;
let importError;
try {
  ({ default: createPlugin } = await import('../../src/index.js'));
} catch (error) {
  importError = error;
  createPlugin = null;
}

/**
 * Invokes the plugin's transform hook with a fresh mock plugin
 * context and records every `addWatchFile` argument.
 */
async function runTransform (plugin, source, id, { nodeEnv } = {}) {
  const previousNodeEnv = process.env.NODE_ENV;
  if (nodeEnv !== undefined) process.env.NODE_ENV = nodeEnv;

  const watchFiles = [];
  const pluginContext = {
    addWatchFile (file) {
      watchFiles.push(posix(file));
    }
  };

  try {
    const result = await plugin.transform.handler.call(pluginContext, source, id);
    return { watchFiles, result };
  } finally {
    if (nodeEnv !== undefined) process.env.NODE_ENV = previousNodeEnv;
  }
}

describe('A5: plugin watch registration', { skip: createPlugin === null ? `vite not installed: ${importError?.message}` : false }, () => {
  let plugin;

  before(async () => {
    process.env.NODE_ENV = 'development';
    plugin = await createPlugin({
      watch: true,
      warnDuplicatedImports: false
    });
  });

  test('registers exactly this entry\'s dependency graph', async () => {
    const { watchFiles, result } = await runTransform(plugin, read(entryA), entryA);

    assert.ok(result && (result.code || typeof result === 'object'));
    assert.deepEqual([...watchFiles].sort(), watchSetA);
  });

  test('concurrent entries sharing a chunk register only their own graph', async () => {
    const [runA, runB] = await Promise.all([
      runTransform(plugin, read(entryA), entryA),
      runTransform(plugin, read(entryB), entryB)
    ]);

    assert.deepEqual([...runA.watchFiles].sort(), watchSetA);
    assert.deepEqual([...runB.watchFiles].sort(), watchSetB);

    // Each transform context is independent; neither call may see the
    // other entry path or the other entry's private chunk.
    assert.ok(!runA.watchFiles.some((file) => file.includes('entry-b')));
    assert.ok(!runB.watchFiles.some((file) => file.includes('entry-a')));
    assert.ok(!runA.watchFiles.some((file) => file.includes('b-only')));
    assert.ok(!runB.watchFiles.some((file) => file.includes('a-only')));
    assert.equal(runA.watchFiles.length, 3);
    assert.equal(runB.watchFiles.length, 3);

    // The shared chunk is registered by both transforms.
    assert.ok(runA.watchFiles.includes(posix(sharedChunk)));
    assert.ok(runB.watchFiles.includes(posix(sharedChunk)));
  });

  test('repeated transform of the same entry refreshes the watch list', async () => {
    const first = await runTransform(plugin, read(entryA), entryA);
    assert.deepEqual([...first.watchFiles].sort(), watchSetA);

    // Re-transform the same id with source that no longer includes chunks.
    const second = await runTransform(
      plugin,
      'float standaloneAfterHmr () { return 0.0; }\n',
      entryA
    );
    assert.deepEqual(second.watchFiles, []);
    assert.ok(second.result.code.includes('standaloneAfterHmr'));

    // Restoring the original source registers the graph again.
    const third = await runTransform(plugin, read(entryA), entryA);
    assert.deepEqual([...third.watchFiles].sort(), watchSetA);
  });

  test('watch:false registers no watch files even in development', async () => {
    const quietPlugin = await createPlugin({ watch: false, warnDuplicatedImports: false });
    const { watchFiles } = await runTransform(quietPlugin, read(entryA), entryA);
    assert.deepEqual(watchFiles, []);
  });

  test('production mode registers no watch files', async () => {
    // `prod` is captured when the plugin factory runs, so the environment
    // must be production BEFORE creating the plugin.
    const previousNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const prodPlugin = await createPlugin({ watch: true, warnDuplicatedImports: false });
      const { watchFiles } = await runTransform(prodPlugin, read(entryA), entryA);
      assert.deepEqual(watchFiles, []);
    } finally {
      process.env.NODE_ENV = previousNodeEnv;
    }
  });

  test('a rejected onComplete fails the transform but the next one registers correctly', async () => {
    let shouldFail = true;
    const isolatingPlugin = await createPlugin({
      watch: true,
      warnDuplicatedImports: false,
      onComplete: async (shader) => {
        if (shouldFail) {
          shouldFail = false;
          throw new Error('plugin onComplete failure');
        }
        return shader;
      }
    });

    const failingContext = { addWatchFile () { throw new Error('addWatchFile must not run after onComplete failure'); } };
    await assert.rejects(
      isolatingPlugin.transform.handler.call(failingContext, read(entryA), entryA),
      /plugin onComplete failure/
    );

    const next = await runTransform(isolatingPlugin, read(entryB), entryB);
    assert.deepEqual([...next.watchFiles].sort(), watchSetB);
    assert.ok(next.result.code.includes('entryBValue'));
  });
});
