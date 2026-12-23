import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'electron-vite';

// All runtime code is bundled, so the packaged app ships no node_modules.
export default defineConfig({
  main: { build: { externalizeDeps: false } },
  preload: {
    // Sandboxed preload scripts must be CommonJS.
    build: { externalizeDeps: false, rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } } },
  },
  renderer: { plugins: [svelte()] },
});
