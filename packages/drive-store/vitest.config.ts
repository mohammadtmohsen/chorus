import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: { name: 'drive-store', environment: 'node', include: ['src/**/*.test.ts'] },
})
