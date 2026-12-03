/**
 * Browser smoke test against the REAL Tone.js bundle.
 *
 * Loaded from tests/browser-smoke.html served by the local static server.
 * It checks that:
 *  - the app graph builds with the real Tone nodes,
 *  - a galaxy can be deleted during playback while its audio nodes are
 *    disposed (Tone's real dispose() must not throw),
 *  - the metronome reschedules the remaining galaxies,
 *  - the UI index/counter stay consistent.
 *
 * Results are written to #result so headless Chrome can print them.
 */

import DrumGrid from "../model/DrumGrid.js";
import DrumSequence from "../model/DrumSequence.js";
import Ball from "../model/Ball.js";
import Metronome from "../utility/Metronome.js";
import GridStateUpdater from "../state/GridStateUpdater.js";
import GraphicRenderer from "../utility/GraphicRenderer.js";
import Controller from "../controllers/Controller.js";

const results = [];
const log = (ok, name, detail) => {
    results.push({ ok, name, detail });
};
const note = (name, detail) => {
    // environmental observation, not an assertion about the app
    results.push({ ok: true, note: true, name, detail });
};

try {
    // best effort: headless Chrome rejects the autoplay gesture, which is
    // fine for graph/dispose checks (no audible output is needed)
    await Tone.context.resume();
} catch (e) {
    log(false, "Tone.context.resume", String(e));
}

function makeGalaxy(num, den) {
    let sequence = new DrumSequence();
    sequence.setTimeDivision(num, den);
    sequence.drumUniverseList.forEach((universe, u) => {
        // headless Chrome cannot decode the sample buffers without a real
        // audio device; muting keeps the note path alive (it still walks
        // the sound modules) while avoiding buffer assertions.
        universe.gCenter.isMuted = true;
        if (u > 1) return;
        let ball = new Ball(20 + u * 10, -30, 0, 0, 10, "#E3655B");
        ball.isStepTriggered = true;
        ball.isMuted = true;
        universe.balls.push(ball);
        universe.gCenter.targets = universe.balls;
    });
    return sequence;
}

try {
    let grid = new DrumGrid([makeGalaxy(3, 4), makeGalaxy(5, 8), makeGalaxy(4, 4)]);
    let stateUpdater = new GridStateUpdater(grid);
    let renderer = new GraphicRenderer(grid);
    let metronome = new Metronome(grid);
    metronome.stateUpdate.push(stateUpdater.updateState.bind(stateUpdater));
    let controller = new Controller(grid, metronome, renderer, stateUpdater);
    metronome.updateMetronome();
    metronome.updateBpm(70);

    // malformed/deleted row must not crash the GUI
    log(grid.sequenceList.length === 3, "initial galaxies = 3");

    // count notes played by the galaxy that will be deleted
    const deleted = grid.sequenceList[1];
    let deletedModules = [];
    deleted.drumUniverseList.forEach(u => {
        u.balls.concat(u.gCenter).forEach(b => {
            if (b.soundModule) deletedModules.push(b.soundModule);
        });
    });

    // Note: with real Tone we observe the audio graph, not note counters.
    // The strongest offline-verifiable signal is that dispose() cleared
    // every node: the module references are nulled and disposed.
    // wait for the sample buffers so the first trigger doesn't throw a
    // "buffer is not loaded" error (Tone load is asynchronous)
    try {
        await Promise.race([
            Tone.loaded(),
            new Promise(r => setTimeout(r, 3000))
        ]);
    } catch (e) {
        note("sample buffers not loadable in headless Chrome", String(e));
    }

    metronome.play();
    controller.changeRow(1);
    let playingBefore = metronome.playing;
    let transportStateBefore = Tone.Transport.state;

    // let the transport run for a moment
    await new Promise(r => setTimeout(r, 350));

    const ok = controller.deleteSequence(1);

    log(ok === true, "deleteSequence returned true");
    log(grid.sequenceList.length === 2, "two galaxies remain");
    log(metronome.playing === true && playingBefore === true,
        "metronome kept playing through the deletion");
    log(metronome.signatures.map(s => s.num + "/" + s.den).join(",") === "3/4,4/4",
        "signatures recomputed from survivors", metronome.signatures.map(s => s.num + "/" + s.den).join(","));
    log(metronome.eventsId.length === 2, "one transport event per survivor", String(metronome.eventsId.length));
    log(stateUpdater.stateList.length === 2, "state list rebuilt");
    log(controller.sequenceIndex === 1 && renderer.currentRow === 1,
        "index / renderer row consistent");
    log(controller.rowCounter.children.length === 2, "row counter blocks = 2");

    let allDisposed = true;
    deletedModules.forEach(sm => {
        if (sm.disposed !== true || sm.module !== null ||
            sm.gainNode !== null || sm.channelNode !== null) {
            allDisposed = false;
        }
    });
    log(allDisposed, "deleted galaxy's real Tone nodes disposed",
        deletedModules.map(sm => `${sm.disposed}/${sm.module === null}`).join(","));

    // the deleted galaxy's sound modules are unreachable from the live model
    let reachable = new Set();
    grid.sequenceList.forEach(s => {
        s.drumUniverseList.forEach(u => {
            u.balls.concat(u.gCenter).forEach(b => {
                if (b.soundModule) reachable.add(b.soundModule);
            });
        });
    });
    let leaked = deletedModules.some(m => reachable.has(m));
    log(!leaked, "no live ball points to a disposed module");

    // let it run a bit more to make sure nothing throws while playing
    await new Promise(r => setTimeout(r, 800));
    log(metronome.playing === true, "still playing after rescheduled steps");
    log(transportStateBefore === "started" &&
        Tone.Transport.state === "started",
        "real transport still started after the rebuild", Tone.Transport.state);

    metronome.stop();

    // ---- only one galaxy: refusal ----
    controller.changeRow(0);
    controller.deleteSequence(1);
    log(grid.sequenceList.length === 1, "down to one galaxy");
    log(controller.deleteSequence(0) === false, "last galaxy deletion refused");
    log(controller.deleteSequenceMenuItem.classList.contains("hidden"),
        "delete entry hidden with one galaxy");
    log(controller.sequenceIndex === 0 && renderer.currentRow === 0,
        "index clamped to 0");
} catch (e) {
    log(false, "unexpected exception", String(e && e.stack || e));
}

const failed = results.filter(r => !r.ok);

document.querySelector("#result").textContent = JSON.stringify({
    total: results.length,
    failed: failed.length,
    results
}, null, 2);

document.title = failed.length === 0 ? "SMOKE-OK" : "SMOKE-FAIL";
