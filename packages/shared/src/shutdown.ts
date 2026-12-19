interface ShutdownLogger {
  info(fields: { signal: string }, message: string): void
  error(fields: { err: unknown }, message: string): void
}

export function registerShutdown(logger: ShutdownLogger, close: () => Promise<unknown>): void {
  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    logger.info({ signal }, 'shutting down')
    try {
      await close()
      process.exit(0)
    } catch (error: unknown) {
      logger.error({ err: error }, 'shutdown failed')
      process.exit(1)
    }
  }

  process.once('SIGTERM', () => void shutdown('SIGTERM'))
  process.once('SIGINT', () => void shutdown('SIGINT'))
}
