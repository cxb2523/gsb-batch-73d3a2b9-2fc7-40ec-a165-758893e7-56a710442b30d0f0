# three-forcegraph headless tests

These tests run the kapsule directly under Node (no browser / WebGL needed) to
verify scene-object and GPU-resource synchronization across repeated
`graphData` updates.

## Run

```sh
npm test
```

## What is covered (`sync.test.mjs`)

1. Incremental node/link add & remove on repeated `graphData` replacement.
2. `nodeVisibility` / `linkVisibility` filtering — objects leave the scene and
   are rebuilt with current styles when made visible again.
3. Shared default sphere geometry/material reference counting (no premature
   disposal; released once the last owner leaves).
4. Shared default cylinder/line materials across links, including recoloring.
5. User-provided shared `nodeThreeObject` resources.
6. User-provided shared `linkMaterial`.
7. Cyclic directional particle groups and arrows removed with their link.
8. `emitParticle` single-hop groups: expiry cleanup and link-removal cleanup,
   including removal of the emptied group itself.
9. `tickFrame` keeps advancing the force layout and particle animation after
   data replacements.
10. Full `graphData` swap releases orphaned resources while keeping reused
    ones; a same-id/same-size node keeps its geometry.
11. Shared custom single-hop particle resources survive a co-owner's expiry.
12. `refresh()` rebuilds everything safely.
13. Per-frame curved-tube geometry rebuilds do not leak across ticks.
14. `emitParticle` ignores links hidden by `linkVisibility`.

## Harness notes

- `register-hook.mjs` stubs the browser global (`window`) the source expects
  and registers `esm-loader.mjs`, which lets Node resolve the Rollup-style
  extensionless relative imports used under `src/` (e.g. `./utils/three-gc`).
- `helpers.mjs` instruments `BufferGeometry` / `Material` / `Texture`
  `dispose()` so tests can assert exactly when GPU resources are released.
