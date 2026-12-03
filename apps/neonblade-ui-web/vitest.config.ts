import path from "node:path";
import { defineConfig } from "vitest/config";

// GridScene verification runs in jsdom with a hand-controlled
// requestAnimationFrame clock and a mocked Canvas 2D context (see
// src/lib/components/ui/backgrounds/GridScene/GridScene.test.tsx and
// src/app/demo/grid-scene/page.test.tsx).
export default defineConfig({
  // The app uses the `@/*` -> `src/*` path alias (see tsconfig.json).
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
    },
  },
  // The component source uses the automatic JSX runtime (as Next.js does).
  esbuild: {
    jsx: "automatic",
  },
  test: {
    environment: "jsdom",
    include: ["src/**/*.{test,spec}.{ts,tsx}"],
    globals: false,
    // CSS imports from components (e.g. corner-cut-button.css) are irrelevant
    // to these logic tests; do not attempt stylesheet processing.
    css: false,
    testTimeout: 15_000,
  },
});
