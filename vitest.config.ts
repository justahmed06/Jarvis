import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
  esbuild: { include: /\.(?:[cm]?ts|[jt]sx)$/ },
  test: {
    globals: true,
    environment: 'node',
  },
  resolve: {
    alias: {
      '@shared': path.resolve(__dirname, './src/shared'),
    },
  },
});
