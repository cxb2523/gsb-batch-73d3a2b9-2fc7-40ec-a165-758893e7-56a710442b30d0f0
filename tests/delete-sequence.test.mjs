/**
 * Local, dependency-free verification of the "delete galaxy" chain.
 *
 * Run with:  node tests/delete-sequence.test.mjs
 *
 * The app modules are loaded against a fake Tone.js (virtual Transport)
 * and a fake DOM, so the full Controller / Metronome / DrumGrid / sound
 * module wiring can be exercised in Node without a browser or npm install.
 */

import assert from "node:assert/strict";

import { installFakeTone, getTransport } from "./fake-tone.mjs";
import { installFakeDom } from "./fake-dom.mjs";

// Tone and document must exist before the app modules are evaluated,
// because FxWrapper and friends build audio nodes at import time.
installFakeTone(globalThis);
const dom = installFakeDom(globalThis);
const transport = getTransport();

const { default: DrumGrid } = await import("../model/DrumGrid.js");
const { default: DrumSequence } = await import("../model/DrumSequence.js");
const { default: DrumUniverse } = await import("../model/DrumUniverse.js");
const { default: Ball } = await import("../model/Ball.js");
const { default: Metronome } = await import("../utility/Metronome.js");
const { default: GridStateUpdater } = await import("../state/GridStateUpdater.js");
const { default: GraphicRenderer } = await import("../utility/GraphicRenderer.js");
const { default: Controller } = await import("../controllers/Controller.js");

const PPQ = transport.PPQ;

// ------------------------------------------------------------------------- //
// helpers
// ------------------------------------------------------------------------- //

let passed = 0;
let failed = 0;

function test(name, fn) {
    try {
        fn();
        passed++;
        console.log(`  ok   ${name}`);
    } catch (e) {
        failed++;
        console.error(`  FAIL ${name}`);
        console.error(`       ${e.stack || e.message}`);
    }
}

function section(name) {
    console.log(`\n# ${name}`);
}

/**
 * Builds a galaxy with `num` systems. The first system gets one
 * step-triggered ball so that every step produces an observable note,
 * and the second system gets one too.
 */
function makeGalaxy(num, den, { withBalls = true } = {}) {
    let sequence = new DrumSequence();
    sequence.setTimeDivision(num, den);

    if (withBalls) {
        sequence.drumUniverseList.forEach((universe, u) => {
            if (u > 1) return;
            let ball = new Ball(20 + u * 10, -30, 0, 0, 10, "#E3655B");
            ball.isStepTriggered = true;
            ball.note = "C3";
            universe.balls.push(ball);
            universe.gCenter.targets = universe.balls;
        });
    }

    return sequence;
}

/**
 * Creates the whole application graph (grid, state updater, renderer,
 * metronome, controller) exactly like main.js does.
 */
function createApp(specs) {
    let sequenceList = specs.map(s => makeGalaxy(s[0], s[1]));
    let grid = new DrumGrid(sequenceList);
    let stateUpdater = new GridStateUpdater(grid);
    let renderer = new GraphicRenderer(grid);
    let metronome = new Metronome(grid);
    metronome.stateUpdate.push(stateUpdater.updateState.bind(stateUpdater));
    let controller = new Controller(grid, metronome, renderer, stateUpdater);

    metronome.updateMetronome();
    metronome.updateBpm(70);

    return { grid, stateUpdater, renderer, metronome, controller, sequenceList };
}

/**
 * Collects every audio node reachable from a galaxy's universe list,
 * used to prove they are disposed/disconnected after deletion.
 */
function collectAudioNodes(sequence) {
    let soundModules = [];
    let nodes = [];

    sequence.drumUniverseList.forEach(universe => {
        let collected = collectUniverseAudio(universe);
        soundModules.push(...collected.soundModules);
        nodes.push(...collected.nodes);
    });

    return { soundModules, nodes };
}

/**
 * Collects every audio node reachable from a single universe.
 */
function collectUniverseAudio(universe) {
    let soundModules = [];
    let nodes = [];

    universe.balls.concat(universe.gCenter).forEach(ball => {
        let sm = ball.soundModule;
        if (!sm) return;
        soundModules.push(sm);
        [sm.module, sm.channelNode, sm.gainNode,
            sm.delaySendGain, sm.reverbSendGain]
            .forEach(n => { if (n) nodes.push(n); });
        sm.effects.forEach(fx => nodes.push(fx));
    });

    return { soundModules, nodes };
}

/**
 * Records which sequence objects actually receive metronome steps.
 */
function spyGridSteps(grid) {
    let stepped = [];
    let originalNext = grid.next.bind(grid);
    grid.next = function (index) {
        if (this.sequenceList[index]) {
            stepped.push(this.sequenceList[index]);
        }
        return originalNext(index);
    };
    return stepped;
}

function activeRowIndex(rowCounter) {
    for (let i = 0; i < rowCounter.children.length; i++) {
        if (rowCounter.children[i].classList.contains("row-counter-block-active")) {
            return i;
        }
    }
    return -1;
}

// ------------------------------------------------------------------------- //
// Case 1: deletion while playing
// ------------------------------------------------------------------------- //
section("deleting a galaxy while playing");

{
    transport.reset();

    let app = createApp([[3, 4], [5, 8], [4, 4]]);
    let { grid, stateUpdater, renderer, metronome, controller } = app;

    let deleted = grid.sequenceList[1];
    let survivorA = grid.sequenceList[0];
    let survivorC = grid.sequenceList[2];
    let audio = collectAudioNodes(deleted);

    let stepped = spyGridSteps(grid);

    // start playback and let every galaxy play a few steps
    metronome.play();
    transport.advance(PPQ * 10);

    let playingBefore = metronome.playing;
    let runningBefore = transport.running;
    assert.equal(playingBefore, true, "metronome is playing before delete");

    // position the UI on the galaxy that will be deleted
    controller.changeRow(1);
    assert.equal(controller.sequenceIndex, 1);

    // baseline: deleted galaxy has already emitted through its modules
    let baselineNotes = audio.soundModules.map(sm =>
        sm.module && sm.module.playedNotes ? sm.module.playedNotes.length : 0);

    // ---- delete #1 while it is playing and is the selected row ----
    let ok = controller.deleteSequence(1);

    console.log("  · signatures:", JSON.stringify(metronome.signatures));
    console.log("  · multipliers:", JSON.stringify(metronome.multiplier));
    console.log("  · denLcm:", metronome.denLcm,
        "| transport signature:", JSON.stringify(transport.timeSignature));
    console.log("  · scheduled repeat events:", metronome.eventsId.length);

    test("returns true and removes exactly one galaxy", () => {
        assert.equal(ok, true);
        assert.equal(grid.sequenceList.length, 2);
        assert.equal(grid.sequenceList[0], survivorA);
        assert.equal(grid.sequenceList[1], survivorC);
    });

    test("metronome keeps playing and the transport keeps running", () => {
        assert.equal(metronome.playing, true);
        assert.equal(transport.running, true);
    });

    test("public signature and per-galaxy multipliers are recomputed from survivors", () => {
        // 3/4 and 4/4 -> denLcm 4, multipliers 1 and 1, measure 3 lcm 4 = 12
        assert.deepEqual(metronome.signatures.map(s => `${s.num}/${s.den}`),
            ["3/4", "4/4"]);
        assert.deepEqual(metronome.multiplier, [1, 1]);
        assert.equal(metronome.denLcm, 4);
        assert.deepEqual(transport.timeSignature, [12, 4]);
        assert.equal(metronome.eventsId.length, 2,
            "exactly one repeat event per surviving galaxy, no stale ids");
    });

    test("state list is rebuilt for the survivors only", () => {
        assert.equal(stateUpdater.stateList.length, 2);
        assert.equal(stateUpdater.stateList[0].length, 3);
        assert.equal(stateUpdater.stateList[1].length, 4);
        let liveUniverses = stateUpdater.stateList
            .flat()
            .map(s => s.drumUniverse);
        assert.ok(!liveUniverses.includes(deleted.drumUniverseList[0]),
            "deleted universes are not updated anymore");
    });

    test("all sound modules of the deleted galaxy are released", () => {
        assert.equal(deleted.drumUniverseList.length, 0);
        assert.equal(audio.soundModules.length > 0, true);
        audio.soundModules.forEach(sm => {
            assert.equal(sm.disposed, true);
            assert.equal(sm.gainNode, null);
            assert.equal(sm.channelNode, null);
            assert.equal(sm.module, null);
        });
        audio.nodes.forEach(node => {
            assert.equal(node.disposed, true, "audio node disposed");
            assert.equal(node._connections.length, 0,
                "audio node disconnected from master/FX bus");
        });
    });

    test("deleted galaxy can no longer emit a note", () => {
        let samplerNodes = audio.soundModules
            .map(sm => sm.module)
            .filter(Boolean);
        // modules are nulled by dispose; keep the captured nodes instead
        let capturedSamplers = audio.nodes.filter(n =>
            n.playedNotes !== undefined);
        assert.ok(capturedSamplers.length > 0, "samplers were captured");
        let before = capturedSamplers.map(n => n.playedNotes.length);

        // direct trigger on the old module must be a no-op now
        audio.soundModules.forEach(sm => sm.triggerNote && sm.triggerNote("C3"));

        capturedSamplers.forEach((n, i) => {
            assert.equal(n.playedNotes.length, before[i],
                "disposed sampler does not record new notes");
        });
    });

    test("current row, row counter and renderer stay consistent", () => {
        assert.equal(controller.sequenceIndex, 1,
            "same visible galaxy (index shifted left)");
        assert.equal(renderer.currentRow, 1);
        assert.equal(dom.byId["drum-sequence-universes-container"].children.length, 4,
            "4 systems of the survivor now rendered");
        assert.equal(controller.rowCounter.children.length, 2,
            "two row-counter blocks");
        assert.equal(activeRowIndex(controller.rowCounter), 1);
    });

    test("delete entry is still visible with two galaxies left", () => {
        assert.equal(controller.deleteSequenceMenuItem.classList.contains("hidden"), false);
    });

    test("remaining galaxies continue from the next beat; deleted never fires", () => {
        let before = stepped.length;
        transport.advance(PPQ * 12);
        let after = stepped.slice(before);

        assert.ok(after.length > 0, "steps were fired after deletion");
        assert.ok(after.includes(survivorA), "survivor A is stepping");
        assert.ok(after.includes(survivorC), "survivor C is stepping");
        assert.ok(!after.includes(deleted), "deleted galaxy never steps again");

        // and the deleted galaxy produced no notes while the survivors did
        let capturedSamplers = audio.nodes.filter(n => n.playedNotes !== undefined);
        let deletedCounts = capturedSamplers.map(n => n.playedNotes.length);
        let survivorNotes = [];
        [survivorA, survivorC].forEach(s => {
            s.drumUniverseList.forEach(u => {
                u.balls.concat(u.gCenter).forEach(b => {
                    if (b.soundModule && b.soundModule.module &&
                        b.soundModule.module.playedNotes) {
                        survivorNotes.push(b.soundModule.module.playedNotes.length);
                    }
                });
            });
        });
        // deleted nodes froze; survivor nodes kept growing
        assert.ok(deletedCounts.every((c, i) => c === baselineNotes[i]),
            "deleted galaxy's note counters are frozen");
        assert.ok(survivorNotes.some(c => c > 0),
            "surviving galaxies keep sounding");
    });

    test("state updates keep running without touching the deleted galaxy", () => {
        stateUpdater.updateState();
        stateUpdater.updateSoundModule();
    });
}

// ------------------------------------------------------------------------- //
// Case 2: deletion while stopped
// ------------------------------------------------------------------------- //
section("deleting a galaxy while stopped");

{
    transport.reset();

    let app = createApp([[3, 4], [5, 8]]);
    let { grid, stateUpdater, renderer, metronome, controller } = app;

    let deleted = grid.sequenceList[1];
    let survivor = grid.sequenceList[0];
    let audio = collectAudioNodes(deleted);

    metronome.play();
    transport.advance(PPQ * 6);
    metronome.stop();

    controller.changeRow(1);

    test("metronome is stopped before deletion", () => {
        assert.equal(metronome.playing, false);
        assert.equal(transport.running, false);
    });

    let ok = controller.deleteSequence(1);

    test("deletion succeeds and stays stopped", () => {
        assert.equal(ok, true);
        assert.equal(grid.sequenceList.length, 1);
        assert.equal(grid.sequenceList[0], survivor);
        assert.equal(metronome.playing, false);
        assert.equal(transport.running, false);
    });

    test("signature/multipliers now reflect the only survivor", () => {
        assert.deepEqual(metronome.signatures.map(s => `${s.num}/${s.den}`), ["3/4"]);
        assert.deepEqual(metronome.multiplier, [1]);
        assert.equal(metronome.denLcm, 4);
        assert.deepEqual(transport.timeSignature, [3, 4]);
        assert.equal(metronome.eventsId.length, 1);
    });

    test("index clamped to the remaining galaxy, UI consistent", () => {
        assert.equal(controller.sequenceIndex, 0);
        assert.equal(renderer.currentRow, 0);
        assert.equal(controller.rowCounter.children.length, 1);
        assert.equal(activeRowIndex(controller.rowCounter), 0);
    });

    test("deleted galaxy's audio is released and silent", () => {
        audio.soundModules.forEach(sm => assert.equal(sm.disposed, true));
        audio.nodes.forEach(n => {
            assert.equal(n.disposed, true);
            assert.equal(n._connections.length, 0);
        });
        deleted.drumUniverseList.forEach(u => assert.equal(u.disposed, true));
    });

    test("nothing fires while stopped after deletion", () => {
        let before = audio.nodes.filter(n => n.playedNotes).map(n => n.playedNotes.length);
        transport.advance(PPQ * 20);
        audio.nodes.filter(n => n.playedNotes).forEach((n, i) => {
            assert.equal(n.playedNotes.length, before[i]);
        });
    });
}

// ------------------------------------------------------------------------- //
// Case 3: only one galaxy left
// -----------------------------------------------------------------// //

section("deleting when only one galaxy remains");

{
    transport.reset();

    let app = createApp([[4, 4]]);
    let { grid, metronome, controller, renderer } = app;

    test("delete entry is hidden with one galaxy", () => {
        assert.equal(controller.deleteSequenceMenuItem.classList.contains("hidden"), true);
    });

    test("deletion is refused and nothing is disposed", () => {
        let universe = grid.sequenceList[0].drumUniverseList[0];
        let module = universe.gCenter.soundModule;
        let ok = controller.deleteSequence(0);
        assert.equal(ok, false);
        assert.equal(grid.sequenceList.length, 1);
        assert.equal(universe.disposed, false);
        assert.equal(module.disposed, false);
    });

    test("signature/scheduling untouched", () => {
        assert.deepEqual(metronome.signatures.map(s => `${s.num}/${s.den}`), ["4/4"]);
        assert.deepEqual(metronome.multiplier, [1]);
        assert.equal(metronome.eventsId.length, 1);
        assert.equal(controller.sequenceIndex, 0);
        assert.equal(renderer.currentRow, 0);
        assert.equal(controller.rowCounter.children.length, 1);
    });

    test("delete entry stays hidden after a row refresh", () => {
        controller.changeRow(0);
        assert.equal(controller.deleteSequenceMenuItem.classList.contains("hidden"), true);
    });
}

// ------------------------------------------------------------------------- //
// Edge case: non-last deletion, wrapping index and keyboard traversal
// ------------------------------------------------------------------------- //
section("index bounds and keyboard traversal after deleting a non-last galaxy");

{
    transport.reset();

    let app = createApp([[2, 4], [3, 4], [5, 8], [4, 4]]);
    let { grid, metronome, controller, renderer } = app;

    /** Simulates the keydown handler installed by the Controller. */
    function press(keyCode) {
        document.body.onkeydown({ keyCode, preventDefault() {} });
    }

    // put the UI on the last galaxy, delete a middle one: index must shift
    controller.changeRow(3);
    controller.deleteSequence(1);

    test("index stays in range after deleting an earlier galaxy", () => {
        assert.equal(grid.sequenceList.length, 3);
        assert.equal(controller.sequenceIndex, 2);
        assert.equal(renderer.currentRow, 2);
        assert.equal(controller.rowCounter.children.length, 3);
        assert.equal(activeRowIndex(controller.rowCounter), 2);
        assert.ok(controller.sequenceIndex < grid.sequenceList.length);
    });

    test("up/down arrows traverse all remaining galaxies without running out", () => {
        let seen = new Set();
        for (let i = 0; i < 10; i++) {
            press(40); // down
            assert.ok(controller.sequenceIndex >= 0 &&
                controller.sequenceIndex < grid.sequenceList.length,
                `index ${controller.sequenceIndex} is in [0, ${grid.sequenceList.length})`);
            seen.add(controller.sequenceIndex);
        }
        for (let i = 0; i < 10; i++) {
            press(38); // up
            assert.ok(controller.sequenceIndex >= 0 &&
                controller.sequenceIndex < grid.sequenceList.length,
                `index ${controller.sequenceIndex} is in [0, ${grid.sequenceList.length})`);
            seen.add(controller.sequenceIndex);
        }
        assert.equal(seen.size, grid.sequenceList.length,
            "every remaining galaxy is reachable");
    });

    test("deleting the last remaining galaxy is refused", () => {
        controller.changeRow(0);
        controller.deleteSequence(1);
        assert.equal(grid.sequenceList.length, 2);
        // reach the one-galaxy state
        controller.deleteSequence(1);
        assert.equal(grid.sequenceList.length, 1);
        assert.equal(controller.sequenceIndex, 0);
        assert.equal(renderer.currentRow, 0);
        assert.equal(controller.rowCounter.children.length, 1);
        assert.equal(controller.deleteSequenceMenuItem.classList.contains("hidden"), true);
        assert.equal(controller.deleteSequence(0), false);
        assert.equal(grid.sequenceList.length, 1);
        assert.deepEqual(metronome.signatures.map(s => `${s.num}/${s.den}`), ["2/4"]);
        assert.equal(metronome.eventsId.length, 1);
    });
}

// ------------------------------------------------------------------------- //
// Extra: shrinking a signature must release the trimmed systems' audio
// ------------------------------------------------------------------------- //
section("shrinking a signature releases trimmed systems");

{
    transport.reset();

    let app = createApp([[5, 8]]);
    let { grid, stateUpdater, metronome, controller } = app;
    let sequence = grid.sequenceList[0];

    // the systems that will be trimmed by the smaller numerator
    let trimmed = sequence.drumUniverseList.slice(3);
    let trimmedAudio = trimmed.flatMap(u => collectUniverseAudio(u).nodes);
    let kept = sequence.drumUniverseList.slice(0, 3);

    test("signature shrink disposes the trimmed universes' audio", () => {
        sequence.changeIndex(4);
        sequence.setTimeDivision(3, 8);
        assert.equal(sequence.drumUniverseList.length, 3);
        assert.equal(sequence.index, 0, "index clamped after shrink");
        trimmed.forEach(u => assert.equal(u.disposed, true));
        trimmedAudio.forEach(n => {
            assert.equal(n.disposed, true);
            assert.equal(n._connections.length, 0);
        });
        kept.forEach(u => assert.equal(u.disposed, false));
    });

    test("metronome state list follows the shrink", () => {
        metronome.updateMetronome();
        stateUpdater.updateStateList();
        assert.deepEqual(metronome.signatures.map(s => `${s.num}/${s.den}`), ["3/8"]);
        assert.equal(stateUpdater.stateList[0].length, 3);
        controller.changeRow(0);
        assert.equal(controller.rowCounter.children.length, 1);
    });
}

// ------------------------------------------------------------------------- //
// Summary
// ------------------------------------------------------------------------- //

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
