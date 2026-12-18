import { defineConfig } from 'vitest/config'
import { serverVitestConfig } from '../../scripts/server-vitest-config.mjs'

export default defineConfig({
  ...serverVitestConfig,
  test: {
    ...serverVitestConfig.test,
    globalSetup: ['test/globalSetup.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
})
