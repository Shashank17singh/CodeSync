import { collabKeys } from './collab.js'

interface LockCommands {
  set(key: string, value: string, expiry: 'PX', ttl: number, mode: 'NX'): Promise<string | null>
  eval(script: string, keyCount: 1, key: string, token: string): Promise<unknown>
}

const RELEASE_LOCK = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
return 0
`

export class RedisLocks {
  constructor(private readonly redis: LockCommands) {}

  async acquire(name: string, ttlMs: number): Promise<string | null> {
    const token = globalThis.crypto.randomUUID()
    const result = await this.redis.set(collabKeys.lock(name), token, 'PX', ttlMs, 'NX')
    return result === 'OK' ? token : null
  }

  async release(name: string, token: string): Promise<void> {
    await this.redis.eval(RELEASE_LOCK, 1, collabKeys.lock(name), token)
  }
}
