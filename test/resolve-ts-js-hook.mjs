import { existsSync } from "node:fs"
import { fileURLToPath, pathToFileURL } from "node:url"

/**
 * Test-only ESM resolve hook.
 *
 * The project's TypeScript sources follow the TypeScript convention of using
 * `.js` specifiers for relative imports (for example `./DataReader.js` inside
 * `readOrganyaSong.ts`). tsc and Vite map those to the corresponding `.ts`
 * files, but plain Node's ESM resolver looks for the literal `.js` file.
 *
 * When a relative `.js` import has a sibling `.ts` file, redirect the resolve
 * to it; Node's built-in type stripping (Node >= 23.6 / 24) then compiles the
 * TypeScript directly. This lets the tests import the real source modules
 * without a separate build step.
 */
export async function resolve(specifier, context, nextResolve) {
  if ((specifier.startsWith("./") || specifier.startsWith("../")) && specifier.endsWith(".js")) {
    try {
      const jsPath = fileURLToPath(new URL(specifier, context.parentURL))
      const tsPath = `${jsPath.slice(0, -".js".length)}.ts`
      if (existsSync(tsPath)) {
        return await nextResolve(pathToFileURL(tsPath).href, context)
      }
    } catch {
      // Fall through to the default resolver on any unexpected error.
    }
  }

  return await nextResolve(specifier, context)
}
