/**
 * Test entry point: imports every test module (which register their tests on
 * import) and runs them all. Run with:
 *   node node_modules/tsx/dist/cli.mjs test/runTests.ts
 */
import "./EffectsChain.test";
import "./ConnectionManager.test";
import "./EffectsChainPanel.test";
import { runAll } from "./harness";

runAll().then(() => {
    // jsdom/react-beautiful-dnd leave timers behind; exit explicitly so the
    // process does not hang after all tests have completed.
    setTimeout(() => process.exit(process.exitCode || 0), 50).unref();
});
