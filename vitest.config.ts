import {defineConfig, mergeConfig} from 'vitest/config';
import viteConfig from './vite.config';

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      environment: 'happy-dom',
      setupFiles: 'config/tests-setup',
      // Some legacy Stack/Earwurm tests perform real audio requests
      // through happy-dom, which can be slow under parallel load.
      // Give them enough headroom instead of the default 5s timeout.
      testTimeout: 30_000,
      // Not running tests concurrently because we would
      // need to refactor many tests to more thoroughly reset
      // between each test.
      // sequence: {concurrent: true},
    },
  }),
);
