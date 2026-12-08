import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
export default defineConfig({
  envDir: false, publicDir: false,
  build: {
    outDir: 'dist/visual-smoke', emptyOutDir: true, lib: {
      entry: fileURLToPath(new URL('./smoke-entry.js', import.meta.url)), name: 'VisualStudy',
      formats: ['iife'], fileName: () => 'engine.js',
    }
  },
});
