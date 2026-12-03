// Headless test bootstrap for Node (the library normally runs in a browser and
// reads an optional global `window.THREE`). Stub `window` so src modules load,
// and register the extensionless-import resolve hook used by the Rollup sources.
import { register } from 'node:module';

globalThis.window = globalThis.window || {};

register(new URL('./esm-loader.mjs', import.meta.url));
