/*
 * Loads the cracked library sources (same file order as the Grunt concat
 * task) into the mock browser environment and returns the global __ /
 * cracked namespace plus a handle to the mocks.
 */

"use strict";

var fs = require("fs");
var path = require("path");
var vm = require("vm");

var mocks = require("./mocks");

var repoRoot = path.resolve(__dirname, "..");

// CRACKED_BUNDLE=dist loads the prebuilt dist/cracked.js instead of
// concatenating sources, so the tests can verify the actual build output
var bundlePath = process.env.CRACKED_BUNDLE === "dist"
    ? path.join(repoRoot, "dist", "cracked.js")
    : null;

var bundle;
if (bundlePath) {
    bundle = fs.readFileSync(bundlePath, "utf8");
} else {
    var srcFiles = [
        "src/intro.js", "src/find.js", "src/create.js",
        "src/control.js", "src/nodes.js", "src/sequence.js",
        "src/model.js", "src/macro.js", "src/midi.js", "src/connect.js",
        "src/utilities.js", "src/debug.js", "src/outro.js",
        "src/type.js"
    ];

    // every plugin, sorted for determinism
    var pluginFiles = fs.readdirSync(path.join(repoRoot, "plugins"))
        .filter(function (f) { return /\.js$/.test(f); })
        .sort()
        .map(function (f) { return "plugins/" + f; });

    bundle = srcFiles.concat(pluginFiles)
        .map(function (rel) {
            return fs.readFileSync(path.join(repoRoot, rel), "utf8");
        })
        .join("\n\n");
}

// Run the bundle in THIS realm (indirect-eval semantics) rather than a
// separate vm context: the library's type checks use "fn instanceof
// Function" and "x.constructor.name === ...", which fail across realm
// boundaries. The mocks already make the current global look like a
// browser window, so the IIFE's window.cracked assignment lands here.
vm.runInThisContext(bundle, { filename: "cracked-bundle.js" });

if (!global.cracked || !global.__) {
    throw new Error("cracked failed to initialize under the mocks");
}

module.exports = {
    __: global.__,
    cracked: global.cracked,
    mocks: mocks
};
