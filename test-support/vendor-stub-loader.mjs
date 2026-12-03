// Test-only ESM loader: redirects app.js's dynamic import of the locally
// downloaded Transformers bundle (./vendor/transformers/transformers.min.js,
// which is intentionally absent from a checkout) to the controllable stub in
// this directory. Used only by app-lifecycle.test.js.
export async function resolve(specifier, context, nextResolve) {
  if (specifier.endsWith('vendor/transformers/transformers.min.js')) {
    return {
      url: new URL('./depth-model-stub.mjs', import.meta.url).href,
      shortCircuit: true,
    };
  }
  return nextResolve(specifier, context);
}
