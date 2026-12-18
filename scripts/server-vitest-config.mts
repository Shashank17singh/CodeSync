import { fileURLToPath } from 'node:url'

const packagePath = (path: string): string =>
  fileURLToPath(new URL(`../packages/${path}/src/index.ts`, import.meta.url))

export const serverVitestConfig = {
  resolve: {
    alias: {
      '@codesync/shared': packagePath('shared'),
      '@codesync/collab-client': packagePath('collab-client'),
    },
  },
  test: {
    include: ['test/**/*.test.ts'],
    // Keep worker memory within the budget of local development machines.
    fileParallelism: false,
  },
}
