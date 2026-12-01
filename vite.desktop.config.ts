import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
  root: fileURLToPath(new URL('./src/desktop/renderer', import.meta.url)),
  publicDir: false,
  plugins: [react()],
  build: {
    assetsInlineLimit: 0,
    outDir: fileURLToPath(new URL('./dist/desktop-renderer', import.meta.url)),
    emptyOutDir: true,
  },
});
