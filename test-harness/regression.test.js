"use strict";
/*
 * Regression guard: the changes must not break the neighboring monosynth,
 * the pre-existing toggle_grid semantics, or public method signatures.
 */
var loader = require("./load-cracked");
var __ = loader.__;
var cracked = loader.cracked;

var failures = 0, checks = 0;
function check(name, ok, detail) {
    checks++;
    if (ok) { console.log("  PASS: " + name); }
    else { failures++; console.log("  FAIL: " + name + (detail ? " -> " + detail : "")); }
}

// 1. monosynth still builds and its noteOn/noteOff dispatch exists
__.reset();
__.monosynth();
check("monosynth initializes", __.find("monosynth").length === 1);
var threw = false;
try {
    __("monosynth").monosynth("noteOn", 60);
    __("monosynth").monosynth("noteOff", 60);
} catch (e) { threw = true; }
check("monosynth noteOn/noteOff still callable", !threw);

// 2. polysynth public surface unchanged: init/noteOn/noteOff/update
__.reset();
__.polysynth();
check("polysynth init", __.find("polysynth").length === 1);
var fns = ["noteOn", "noteOff", "update"];
fns.forEach(function (name) {
    check("polysynth('" + name + "') dispatches", (function () {
        try {
            if (name === "update") { __("polysynth").polysynth("update", { lp_frequency: 1200 }); }
            else if (name === "noteOn") { __("polysynth").polysynth("noteOn", { pitch: 60 }); }
            else { __("polysynth").polysynth("noteOff", { pitch: 60 }); }
            return true;
        } catch (e) { return false; }
    })());
});

// 3. update() reaches a live voice without throwing
__.reset();
__.polysynth();
__("polysynth").polysynth("noteOn", { pitch: 60 });
var updateOk = true;
try {
    __("polysynth").polysynth("update", {
        lfo_speed: 7, lfo_intensity: 3, lp_frequency: 800, lp_q: 2
    });
} catch (e) { updateOk = false; }
check("update() applies to an active voice", updateOk);

// 4. legacy toggle_grid semantics preserved: no-op when loop stopped,
// flips when running
__.reset();
__.loop("toggle_grid"); // must not throw while stopped
check("toggle_grid safe while loop stopped", true);
__.loop({ interval: 100 });
__.loop("start");
function gridTime() {
    __().osc({ id: "__g__" });
    var ids = __.find("#__g__");
    var w = cracked._getNode(ids[0]);
    cracked.exec("start", [], ids);
    var t = w.getNativeNode().startCalls.slice(-1)[0];
    cracked.exec("remove", [0], ids);
    return t;
}
var onGrid = gridTime();
__.loop("toggle_grid");
var offGrid = gridTime();
check("toggle_grid flips scheduling while loop running", onGrid !== offGrid);
__.loop("toggle_grid");
check("toggle_grid flips back", gridTime() === onGrid);
__.loop("stop");

// 5. numeric-pitch argument form still works (example uses noteOn(40))
__.reset();
__.polysynth();
var numericOk = true;
try {
    __("polysynth").polysynth("noteOn", 40);
    var id = __.find("polysynth")[0];
    var voices = cracked._getNode(id).getParams().settings.active_voices;
    numericOk = !!voices[40];
    __("polysynth").polysynth("noteOff", 40);
} catch (e) { numericOk = false; }
check("numeric pitch noteOn(40)/noteOff(40) work", numericOk);

console.log("\n" + checks + " checks, " + failures + " failures");
if (failures) { process.exitCode = 1; }
