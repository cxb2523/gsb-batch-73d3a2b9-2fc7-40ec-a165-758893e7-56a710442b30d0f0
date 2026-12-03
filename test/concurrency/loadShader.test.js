/**
 * Isolation and regression tests for `loadShader`.
 *
 * Covers acceptance checks A1–A4 of the dependency-tracking
 * isolation task:
 *  - A1: two entries sharing one chunk transformed concurrently
 *        get independent dependency graphs that never cross.
 *  - A2: recursive imports still throw with a message containing
 *        both the recursive chunk and the caller.
 *  - A3: removeDuplicatedImports skips duplicate chunks; otherwise
 *        warnDuplicatedImports emits a warning and copies are kept.
 *  - A4: a throwing / rejected onComplete cannot leak its context
 *        into the next transform.
 *
 * Run with: node --test test/concurrency/loadShader.test.js
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import loadShader from '../../src/loadShader.js';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = (...parts) => join(here, ...parts);
const read = (path) => readFileSync(path, 'utf8');
const posix = (path) => path.split('\\').join('/');

const options = (overrides = {}) => ({
  removeDuplicatedImports: false,
  warnDuplicatedImports: false,
  defaultExtension: 'glsl',
  importKeywords: ['#include'],
  onComplete: undefined,
  minify: false,
  root: '/',
  ...overrides
});

const entryA = fixture('entry-a.frag');
const entryB = fixture('entry-b.frag');
const sharedChunk = fixture('shared', 'shared.chunk.glsl');
const sharedDep = fixture('shared', 'shared-dep.glsl');
const aOnlyChunk = fixture('shared', 'a-only.glsl');
const bOnlyChunk = fixture('shared', 'b-only.glsl');
const cycleA = fixture('cycles', 'cycle-a.glsl');
const cycleB = fixture('cycles', 'cycle-b.glsl');
const dupEntry = fixture('duplicates', 'dup-entry.frag');
const dupChunk = fixture('duplicates', 'dup-chunk.glsl');

/**
 * Runs `fn` while collecting process `warning` events. Node delivers
 * `process.emitWarning` events on a later tick, so we settle the
 * event loop before returning.
 */
async function collectWarnings (fn) {
  const warnings = [];
  const listener = (warning) => warnings.push(warning);
  process.on('warning', listener);

  try {
    const result = await fn();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    return { result, warnings };
  } finally {
    process.removeListener('warning', listener);
  }
}

function dependencyEdges (result) {
  return [...result.dependentChunks.entries()].map(([caller, chunks]) => ({
    caller: posix(caller),
    chunks: chunks.map(posix)
  }));
}

describe('A1: concurrent entries sharing a chunk', () => {
  test('parallel loadShader calls return isolated dependency maps', async () => {
    const [resultA, resultB] = await Promise.all([
      loadShader(read(entryA), entryA, options()),
      loadShader(read(entryB), entryB, options())
    ]);

    // Each call owns its Map instance — never the shared module map.
    assert.notEqual(resultA.dependentChunks, resultB.dependentChunks);

    const edgesA = dependencyEdges(resultA);
    const edgesB = dependencyEdges(resultB);

    // Entry A's graph contains only entry A and its chain, including
    // the chunk unique to entry A.
    assert.deepEqual(
      edgesA.map(({ caller }) => caller),
      [posix(entryA), posix(sharedChunk)]
    );
    assert.deepEqual(edgesA[0].chunks, [posix(sharedChunk), posix(aOnlyChunk)]);
    assert.deepEqual(edgesA[1].chunks, [posix(sharedDep)]);

    // Entry B's graph contains only entry B and the same shared chain,
    // plus the chunk unique to entry B.
    assert.deepEqual(
      edgesB.map(({ caller }) => caller),
      [posix(entryB), posix(sharedChunk)]
    );
    assert.deepEqual(edgesB[0].chunks, [posix(sharedChunk), posix(bOnlyChunk)]);
    assert.deepEqual(edgesB[1].chunks, [posix(sharedDep)]);

    // No cross-entry paths (or the other entry's private chunk) may
    // appear in either map.
    const allPathsA = JSON.stringify(edgesA).toLowerCase();
    const allPathsB = JSON.stringify(edgesB).toLowerCase();
    assert.ok(!allPathsA.includes('entry-b'));
    assert.ok(!allPathsA.includes('b-only'));
    assert.ok(!allPathsB.includes('entry-a'));
    assert.ok(!allPathsB.includes('a-only'));

    // Outputs stay tied to their own entry source and include their
    // private chunk as well as the shared one.
    assert.ok(resultA.outputShader.includes('entryAValue'));
    assert.ok(resultA.outputShader.includes('aOnlyChunkValue'));
    assert.ok(!resultA.outputShader.includes('entryBValue'));
    assert.ok(!resultA.outputShader.includes('bOnlyChunkValue'));
    assert.ok(resultB.outputShader.includes('entryBValue'));
    assert.ok(resultB.outputShader.includes('bOnlyChunkValue'));
    assert.ok(!resultB.outputShader.includes('entryAValue'));
    assert.ok(!resultB.outputShader.includes('aOnlyChunkValue'));

    // The shared chunk content is inlined in both outputs.
    assert.ok(resultA.outputShader.includes('sharedChunkValue'));
    assert.ok(resultB.outputShader.includes('sharedChunkValue'));
  });

  test('isolates state even when async onComplete interleaves the transforms', async () => {
    const timeline = [];
    const interleavingOnComplete = (tag) => async (shader) => {
      timeline.push(`${tag}:start`);
      await new Promise((resolve) => setTimeout(resolve, 25));
      timeline.push(`${tag}:end`);
      return shader;
    };

    const [resultA, resultB] = await Promise.all([
      loadShader(read(entryA), entryA, options({ onComplete: interleavingOnComplete('A') })),
      loadShader(read(entryB), entryB, options({ onComplete: interleavingOnComplete('B') }))
    ]);

    // The two onComplete calls overlap (B starts before A finishes),
    // which is exactly the dev-server concurrency shape.
    assert.ok(timeline.includes('A:start') && timeline.includes('B:start'));

    assert.notEqual(resultA.dependentChunks, resultB.dependentChunks);
    assert.ok([...resultA.dependentChunks.keys()].every((key) => !key.includes('entry-b')));
    assert.ok([...resultB.dependentChunks.keys()].every((key) => !key.includes('entry-a')));

    // Each map still reports the full inclusion chain, including the
    // entry-private chunk.
    const chunksA = new Set(dependencyEdges(resultA).flatMap(({ chunks }) => chunks));
    const chunksB = new Set(dependencyEdges(resultB).flatMap(({ chunks }) => chunks));
    assert.ok(chunksA.has(posix(sharedChunk)) && chunksA.has(posix(sharedDep)));
    assert.ok(chunksA.has(posix(aOnlyChunk)) && !chunksA.has(posix(bOnlyChunk)));
    assert.ok(chunksB.has(posix(sharedChunk)) && chunksB.has(posix(sharedDep)));
    assert.ok(chunksB.has(posix(bOnlyChunk)) && !chunksB.has(posix(aOnlyChunk)));
  });

  test('repeated transforms of the same entry never accumulate stale edges', async () => {
    const first = await loadShader(read(entryA), entryA, options());

    assert.deepEqual(
      [...first.dependentChunks.keys()].map(posix),
      [posix(entryA), posix(sharedChunk)]
    );

    // Simulate an HMR re-transform of the SAME entry path whose new
    // source no longer imports anything. The second call must start
    // from an empty context instead of reusing the first graph.
    const second = await loadShader(
      'float entryANowStandalone () { return 1.0; }\n',
      entryA,
      options()
    );

    assert.notEqual(first.dependentChunks, second.dependentChunks);
    assert.equal(second.dependentChunks.size, 0);
    assert.ok(second.outputShader.includes('entryANowStandalone'));

    // And transforming the original graph again restores its edges.
    const third = await loadShader(read(entryA), entryA, options());
    assert.notEqual(second.dependentChunks, third.dependentChunks);
    assert.deepEqual(
      [...third.dependentChunks.keys()].map(posix),
      [posix(entryA), posix(sharedChunk)]
    );
  });
});

describe('A2: recursive imports', () => {
  test('A includes B and B includes A throws with both paths in the message', async () => {
    await assert.rejects(
      loadShader(read(cycleA), cycleA, options()),
      (error) => {
        assert.ok(error instanceof Error);
        assert.match(
          error.message,
          /Recursion detected when importing "(.+cycle-a\.glsl)" in "(.+cycle-b\.glsl)"\./
        );
        // The message must name the recursive chunk AND its caller.
        assert.ok(error.message.includes(posix(cycleA)));
        assert.ok(error.message.includes(posix(cycleB)));
        return true;
      }
    );
  });

  test('a failed recursion transform does not poison the next transform', async () => {
    await assert.rejects(
      loadShader(read(cycleA), cycleA, options()),
      /Recursion detected/
    );

    const next = await loadShader(read(entryB), entryB, options());
    assert.ok(next.outputShader.includes('entryBValue'));
    assert.deepEqual(
      [...next.dependentChunks.keys()].map(posix),
      [posix(entryB), posix(sharedChunk)]
    );
  });
});

describe('A3: duplicated imports', () => {
  test('removeDuplicatedImports=true inlines the duplicate chunk once', async () => {
    const { result, warnings } = await collectWarnings(() =>
      loadShader(read(dupEntry), dupEntry, options({
        removeDuplicatedImports: true,
        warnDuplicatedImports: true
      }))
    );

    const definitions = result.outputShader.match(/float duplicatedChunkValue/g) ?? [];
    assert.equal(definitions.length, 1);
    assert.ok(result.outputShader.includes('return duplicatedChunkValue();'));

    // Skipped duplicates are not reported as warnings.
    assert.equal(warnings.length, 0);
  });

  test('removeDuplicatedImports=false with warnDuplicatedImports=true keeps both copies and warns', async () => {
    const { result, warnings } = await collectWarnings(() =>
      loadShader(read(dupEntry), dupEntry, options({
        removeDuplicatedImports: false,
        warnDuplicatedImports: true
      }))
    );

    const definitions = result.outputShader.match(/float duplicatedChunkValue/g) ?? [];
    assert.equal(definitions.length, 2);

    assert.equal(warnings.length, 1);
    assert.ok(warnings[0].message.includes(`'${posix(dupChunk)}' was included multiple times.`));
    assert.ok(warnings[0].detail.includes('Duplicated import found in file'));
    assert.ok(warnings[0].detail.includes(posix(dupEntry)));
    assert.equal(warnings[0].code, 'vite-plugin-glsl');
  });

  test('warnDuplicatedImports=false stays silent while keeping duplicates', async () => {
    const { result, warnings } = await collectWarnings(() =>
      loadShader(read(dupEntry), dupEntry, options({
        removeDuplicatedImports: false,
        warnDuplicatedImports: false
      }))
    );

    assert.equal((result.outputShader.match(/float duplicatedChunkValue/g) ?? []).length, 2);
    assert.equal(warnings.length, 0);
  });
});

describe('A4: onComplete failures isolate the context', () => {
  test('synchronous onComplete throw rejects and the next call succeeds', async () => {
    let calls = 0;
    const brokenOnComplete = () => {
      calls += 1;
      throw new Error('onComplete synchronous failure');
    };

    await assert.rejects(
      loadShader(read(entryA), entryA, options({ onComplete: brokenOnComplete })),
      /onComplete synchronous failure/
    );
    assert.equal(calls, 1);

    const next = await loadShader(read(entryB), entryB, options({
      onComplete: async (shader) => `${shader}\n// completed`
    }));

    assert.ok(next.outputShader.includes('entryBValue'));
    assert.ok(next.outputShader.endsWith('// completed'));
    assert.deepEqual(
      [...next.dependentChunks.keys()].map(posix),
      [posix(entryB), posix(sharedChunk)]
    );
  });

  test('rejected onComplete promise rejects and the next call succeeds', async () => {
    const rejectedOnComplete = () => Promise.reject(new Error('onComplete async failure'));

    await assert.rejects(
      loadShader(read(entryA), entryA, options({ onComplete: rejectedOnComplete })),
      /onComplete async failure/
    );

    const next = await loadShader(read(entryA), entryA, options());
    assert.ok(next.outputShader.includes('entryAValue'));
    assert.notEqual(next.dependentChunks, undefined);
  });

  test('onComplete receives the minified shader and its return value is the output', async () => {
    const received = [];
    const onComplete = async (shader, path) => {
      received.push({ shader, path });
      return `COMPLETED(${shader.length})`;
    };

    const result = await loadShader(read(entryA), entryA, options({
      minify: true,
      onComplete
    }));

    assert.equal(received.length, 1);
    assert.equal(posix(received[0].path), posix(entryA));
    // Minification happened before onComplete: no blank lines remain.
    assert.ok(!received[0].shader.includes('\n\n'));
    assert.equal(result.outputShader, `COMPLETED(${received[0].shader.length})`);
  });
});

describe('public output compatibility', () => {
  test('existing GLSL fixture graph is collected with the same inclusion edges', async () => {
    const main = fixture('..', '..', 'test', 'glsl', 'main.frag');
    const result = await loadShader(read(main), main, options({ defaultExtension: 'glsl' }));

    assert.ok(result.outputShader.includes('chunkRed'));
    assert.ok(result.outputShader.includes('chunkGreen'));
    assert.ok(result.outputShader.includes('chunkRGB'));

    const callers = [...result.dependentChunks.keys()].map(posix);
    assert.ok(callers.some((key) => key.endsWith('test/glsl/main.frag')));
    assert.ok(callers.some((key) => key.endsWith('test/glsl/chunk0.frag')));
    assert.ok(callers.some((key) => key.endsWith('test/glsl/utils/chunk1.glsl')));
  });

  test('existing WGSL fixture graph is collected with the same inclusion edges', async () => {
    const main = fixture('..', '..', 'test', 'wgsl', 'main.wgsl');
    const result = await loadShader(read(main), main, options({ defaultExtension: 'wgsl' }));

    assert.ok(result.outputShader.includes('chunkRed'));
    assert.ok(result.outputShader.includes('chunkGreen'));
    assert.ok([...result.dependentChunks.values()].flat()
      .some((chunk) => posix(chunk).endsWith('test/wgsl/utils/chunk2.wgsl')));
  });
});
