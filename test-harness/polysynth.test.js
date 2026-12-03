/*
 * Verification tests for the polysynth voice lifecycle fixes:
 *
 *  1. Grid state is always restored after noteOn, whether the loop is
 *     running or not and whether voice creation throws.
 *  2. Rapid retrigger of the same pitch creates a fresh, playable voice
 *     without the old voice's delayed removal touching it.
 *  3. After the delayed removal fires, node selectors, node store and
 *     active_voices contain no dangling references.
 *
 * Run: node test-harness/polysynth.test.js
 */

"use strict";

var loader = require("./load-cracked");
var __ = loader.__;
var cracked = loader.cracked;
var mocks = loader.mocks;

var failures = 0;
var checks = 0;

function check(name, condition, detail) {
    checks++;
    if (condition) {
        console.log("  PASS: " + name);
    } else {
        failures++;
        console.log("  FAIL: " + name + (detail ? " -> " + detail : ""));
    }
}

function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

function getSynthNode() {
    var ids = __.find("polysynth");
    if (!ids.length) { throw new Error("no polysynth found"); }
    return cracked._getNode(ids[0]);
}

// public calling convention is __("polysynth").polysynth("noteOn", ...)
function noteOn(args) {
    return __("polysynth").polysynth("noteOn", args);
}

function noteOff(args) {
    return __("polysynth").polysynth("noteOff", args);
}

/*
 * Observe which time base node.start() currently uses. With the grid
 * ignored it equals _context.currentTime; otherwise it equals the loop's
 * next-step time. A throwaway osc is created and immediately removed so it
 * doesn't pollute other assertions.
 */
function schedulingTimeForFreshOscStart() {
    __().osc({ id: "__probe_osc__" });
    var ids = __.find("#__probe_osc__");
    var wrapper = cracked._getNode(ids[0]);
    cracked.exec("start", [], ids);
    var native = wrapper.getNativeNode();
    var when = native.startCalls[native.startCalls.length - 1];
    cracked.exec("remove", [0], ids);
    return when;
}

function main() {
    return runTests().then(function () {
        console.log("\n" + checks + " checks, " + failures + " failures");
        if (failures) {
            process.exitCode = 1;
        }
    });
}

function runTests() {
    return Promise.resolve()
        .then(testGridRestoredWhenLoopStopped)
        .then(testGridRestoredWhenLoopRunning)
        .then(testGridRestoredOnThrow)
        .then(testRapidRetrigger)
        .then(testDelayedRemovalCleanup);
}

/*
 * Scenario 1a: loop NOT running.
 * After noteOn/noteOff the grid must be back in its initial state, so
 * subsequent scheduling uses _context.currentTime, never a stale loop time.
 */
function testGridRestoredWhenLoopStopped() {
    console.log("\n[1a] grid restored after noteOn with loop stopped");
    __.reset();
    __.polysynth();
    var synth = getSynthNode();

    var before = schedulingTimeForFreshOscStart();
    noteOn( { pitch: 60 });
    var after = schedulingTimeForFreshOscStart();

    check("scheduling base time unchanged after noteOn (loop stopped)",
        before === after && after === mocks.getTime(),
        "before=" + before + " after=" + after);
    check("voice registered in active_voices",
        Object.keys(synth.getParams().settings.active_voices).length === 1);

    noteOff( { pitch: 60 });
    var afterOff = schedulingTimeForFreshOscStart();
    check("scheduling base time unchanged after noteOff (loop stopped)",
        afterOff === mocks.getTime(), "afterOff=" + afterOff);
}

/*
 * Scenario 1b: loop IS running. save/restore must return _ignoreGrid to
 * its pre-noteOn value (false), so ramp/attr keep snapping to the grid.
 */
function testGridRestoredWhenLoopRunning() {
    console.log("\n[1b] grid restored after noteOn with loop running");
    __.reset();
    __.polysynth();
    __.loop({ interval: 100 });
    __.loop("start");

    var gridTime = schedulingTimeForFreshOscStart();
    check("loop running puts scheduling on the grid",
        gridTime !== mocks.getTime());

    noteOn( { pitch: 62 });

    check("grid scheduling restored after noteOn (loop running)",
        schedulingTimeForFreshOscStart() === gridTime,
        "expected grid time " + gridTime);

    // a second noteOn must also balance (stack discipline)
    noteOn( { pitch: 64 });
    check("grid scheduling still correct after a second noteOn",
        schedulingTimeForFreshOscStart() === gridTime);

    __.loop("stop");
    check("grid back to current time after loop stop",
        schedulingTimeForFreshOscStart() === mocks.getTime());
}

/*
 * Scenario 1c: voice creation throws. The finally block must still restore
 * the grid state and no half-registered voice may remain.
 */
function testGridRestoredOnThrow() {
    console.log("\n[1c] grid restored even when voice creation throws");
    __.reset();
    __.polysynth();
    var synth = getSynthNode();
    var ctx = mocks.getContext();
    var before = schedulingTimeForFreshOscStart();

    var threw = false;
    var original = ctx.createBiquadFilter;
    ctx.createBiquadFilter = function () { throw new Error("mock creation failure"); };
    try {
        noteOn( { pitch: 65 });
    } catch (e) {
        threw = true;
    } finally {
        ctx.createBiquadFilter = original;
    }

    check("noteOn propagated the creation error", threw);
    check("grid restored after thrown noteOn",
        schedulingTimeForFreshOscStart() === before,
        "before=" + before + " after=" + schedulingTimeForFreshOscStart());
    check("no active voice registered for failed noteOn",
        Object.keys(synth.getParams().settings.active_voices).length === 0);
    check("selector lookup for the failed voice is empty",
        __.find("lowpass").length === 0);

    // subsequent noteOn still works and still balances the grid
    noteOn( { pitch: 65 });
    check("noteOn works again after a failure",
        Object.keys(synth.getParams().settings.active_voices).length === 1);
    check("grid still correct after recovery noteOn",
        schedulingTimeForFreshOscStart() === before);
}

/*
 * Scenario 2: same pitch pressed, released, pressed again quickly (before
 * the first voice's delayed removal fires). The new voice must survive and
 * the old timeout must remove only the old instance.
 */
function testRapidRetrigger() {
    console.log("\n[2] rapid retrigger of the same pitch");
    __.reset();
    __.polysynth();
    var synth = getSynthNode();
    var pitch = 67;

    noteOn( { pitch: pitch });
    var firstId = synth.getParams().settings.active_voices[pitch];
    check("first voice active", !!firstId);
    var firstVoiceNodes = __.find("." + firstId + "_class");
    check("first voice created its node set", firstVoiceNodes.length >= 4,
        "count=" + firstVoiceNodes.length);

    noteOff( { pitch: pitch, envelope: 0.05 });
    check("noteOff clears active_voices entry",
        !synth.getParams().settings.active_voices[pitch]);
    // old nodes remain until the delayed removal (release 50ms + 250ms)
    check("old voice nodes still present right after noteOff",
        __.find("." + firstId + "_class").length === firstVoiceNodes.length);

    // retrigger immediately, well inside the 300ms removal window
    noteOn( { pitch: pitch });
    var secondId = synth.getParams().settings.active_voices[pitch];
    check("new voice gets a distinct instance id",
        !!secondId && secondId !== firstId);
    check("active_voices holds only the new instance",
        Object.keys(synth.getParams().settings.active_voices).length === 1 &&
        synth.getParams().settings.active_voices[pitch] === secondId);

    var secondVoiceNodes = __.find("." + secondId + "_class");
    check("new voice created its own node set", secondVoiceNodes.length >= 4);

    // wait past BOTH possible removal windows (300ms each)
    return sleep(700).then(function () {
        check("old voice nodes removed by its delayed timeout",
            __.find("." + firstId + "_class").length === 0);
        check("NEW voice survived the old voice's delayed removal",
            __.find("." + secondId + "_class").length === secondVoiceNodes.length,
            "found=" + __.find("." + secondId + "_class").length);
        check("active_voices still points at the surviving new instance",
            synth.getParams().settings.active_voices[pitch] === secondId);

        // the new voice must actually be playable: its osc is selectable
        var oscWrappers = __.find("#" + secondId + "_osc");
        check("new voice oscillator exists and is selectable by id",
            oscWrappers.length === 1);
    });
}

/*
 * Scenario 3: after noteOff's delayed removal fires, nothing dangles.
 */
function testDelayedRemovalCleanup() {
    console.log("\n[3] delayed removal leaves no dangling references");
    __.reset();
    __.polysynth();
    var synth = getSynthNode();
    var pitch = 69;

    noteOn( { pitch: pitch });
    var id = synth.getParams().settings.active_voices[pitch];
    var nodeCountBefore = __.find("*").length;
    check("voice present before release",
        __.find("." + id + "_class").length >= 4 &&
        __.find("#" + id + "_adsr").length === 1);

    noteOff( { pitch: pitch, envelope: 0.05 });

    // immediately after noteOff: nodes still selectable, active entry gone
    check("active_voices entry removed immediately on noteOff",
        !synth.getParams().settings.active_voices[pitch]);
    check("voice nodes still present before removal deadline",
        __.find("." + id + "_class").length >= 4);

    return sleep(400).then(function () {
        check("class selector returns nothing after removal",
            __.find("." + id + "_class").length === 0);
        check("id selectors return nothing after removal",
            __.find("#" + id + "_adsr").length === 0 &&
            __.find("#" + id + "_osc").length === 0 &&
            __.find("#" + id + "_lfo").length === 0 &&
            __.find("#" + id + "_lp").length === 0 &&
            __.find("#" + id + "_gain").length === 0);
        check("no active_voices entry left dangling",
            Object.keys(synth.getParams().settings.active_voices).length === 0);
        check("global node store shrank after removal",
            __.find("*").length < nodeCountBefore,
            "before=" + nodeCountBefore + " after=" + __.find("*").length);

        // a second noteOff for the same pitch must be a safe no-op
        var noThrow = true;
        try {
            noteOff( { pitch: pitch });
        } catch (e) {
            noThrow = false;
        }
        check("duplicate noteOff is a safe no-op", noThrow);
    });
}

main();
