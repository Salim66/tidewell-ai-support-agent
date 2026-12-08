import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

/**
 * Separate config so `npm run eval` never runs as part of `npm test` /
 * `npm run verify` — evals call the real OpenAI API and cost real money
 * and real time, unlike the unit tests.
 */
export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('../src', import.meta.url)),
      'server-only': fileURLToPath(
        new URL('../src/test/server-only-stub.ts', import.meta.url),
      ),
    },
  },
  test: {
    include: ['evals/**/*.test.ts'],
    environment: 'node',
    testTimeout: 30_000,
    hookTimeout: 30_000,
    fileParallelism: false, // one shared in-memory database; keep order deterministic
    reporters: ['verbose'],
    setupFiles: ['evals/env-setup.ts'],
  },
})
