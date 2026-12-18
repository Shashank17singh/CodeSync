import type { PrismaClient } from '@codesync/db'
import { RedisLocks, collabKeys } from '@codesync/shared'
import type { Redis } from 'ioredis'
import type { BridgeTransport } from './bridge.js'

export class RedisBridgeTransport implements BridgeTransport {
  private readonly locks: RedisLocks

  constructor(
    private readonly redis: Redis,
    private readonly prisma: PrismaClient,
  ) {
    this.locks = new RedisLocks(redis)
  }

  async readLog(projectId: string): Promise<Uint8Array[]> {
    const entries = await this.redis.lrangeBuffer(collabKeys.updates(projectId), 0, -1)
    return entries.map((entry) => new Uint8Array(entry))
  }

  async append(projectId: string, update: Uint8Array): Promise<void> {
    await this.redis.rpush(collabKeys.updates(projectId), Buffer.from(update))
  }

  async deleteLog(projectId: string): Promise<void> {
    await this.redis.del(collabKeys.updates(projectId), collabKeys.slots(projectId))
  }

  async readState(projectId: string): Promise<Uint8Array | null> {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { ydocState: true },
    })
    return project?.ydocState ?? null
  }

  async publish(channel: string, payload: Uint8Array): Promise<void> {
    await this.redis.publish(channel, Buffer.from(payload))
  }

  async acquire(name: string, ttlMs: number): Promise<string | null> {
    return this.locks.acquire(name, ttlMs)
  }

  async release(name: string, token: string): Promise<void> {
    await this.locks.release(name, token)
  }
}
