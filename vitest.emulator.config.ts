import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/tests/emulator/**/*.test.ts'],
    testTimeout: 30000,
    hookTimeout: 30000,
    fileParallelism: false,
  },
});
