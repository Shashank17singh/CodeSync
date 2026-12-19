import { defineConfig } from 'vitest/config'
import { serverVitestConfig } from '../../scripts/server-vitest-config.mjs'

export default defineConfig({
  ...serverVitestConfig,
  test: {
    ...serverVitestConfig.test,
    testTimeout: 20_000,
  },
})
