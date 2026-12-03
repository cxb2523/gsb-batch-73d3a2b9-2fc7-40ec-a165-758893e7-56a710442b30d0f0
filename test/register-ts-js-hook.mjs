import { register } from "node:module"

// Register the .js -> .ts resolve hook before the test modules are loaded.
// Usage: node --import ./test/register-ts-js-hook.mjs --test test/
register(new URL("./resolve-ts-js-hook.mjs", import.meta.url))
