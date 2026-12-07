import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@': `${root}src`,
      // karma/webpack resolves bare "utils/..." imports against src/
      utils: `${root}src/utils`
    }
  },
  test: {
    include: ['tests/**/*.vitest.js'],
    setupFiles: ['./jasmine-shim.mjs'],
    environment: 'node',
    globals: true
  }
});
