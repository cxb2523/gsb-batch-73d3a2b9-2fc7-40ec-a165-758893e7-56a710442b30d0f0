import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const alias = { '@shared': resolve(__dirname, 'src/shared') };

export default defineConfig({
  main: {
    resolve: { alias },
    build: {
      externalizeDeps: true,
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          // Dependency-free stdio MCP bridge spawned by agent CLIs (agent teams).
          'agentbase-mcp': resolve(__dirname, 'src/main/teams/bridge.ts'),
        },
      },
    },
  },
  preload: {
    resolve: { alias },
    // Sandboxed preloads cannot require node_modules: bundle everything.
    build: { externalizeDeps: false },
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    resolve: { alias: { ...alias, '@': resolve(__dirname, 'src/renderer') } },
    plugins: [react(), tailwindcss()],
    build: {
      rollupOptions: { input: resolve(__dirname, 'src/renderer/index.html') },
    },
  },
});
