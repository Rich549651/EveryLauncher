import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'electron-vite';

// All runtime code is bundled, so the packaged app ships no node_modules.
export default defineConfig({
  // `cleanup` runs without Electron.
  main: { build: { externalizeDeps: false, rollupOptions: { input: { index: 'src/main/index.ts', cleanup: 'src/main/cleanup.ts' } } } },
  preload: {
    // Sandboxed preload scripts must be CommonJS.
    build: { externalizeDeps: false, rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } } },
  },
  renderer: { plugins: [svelte()] },
});
