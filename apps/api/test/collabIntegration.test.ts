import { waitFor } from '../../../scripts/wait-for-test-condition.mjs'
import { createCollabSession, type CollabSession } from '@codesync/collab-client'
import { COLLAB_TOKEN_AUDIENCE } from '@codesync/shared'
import pino from 'pino'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import * as Y from 'yjs'
import { startCollabServer, type CollabServer } from '../../collab/src/server.js'
import { MemoryHub } from '../../collab/src/storage/memory.js'
import { PrismaCatalog } from '../../collab/src/storage/prisma.js'
import { as, config, createRoomFixture, createTestApi, type RoomFixture, type TestApi } from './helpers.js'
import { hubTransport } from './hubTransport.js'

const ORIGIN = 'http://localhost:5173'

class OriginWebSocket extends WebSocket {
  constructor(url: string | URL, protocols?: string | string[]) {
    super(url, protocols, { origin: ORIGIN })
  }
}

describe('API and collab server together', () => {
  let api: TestApi
  let hub: MemoryHub
  let collab: CollabServer
  let fixture: RoomFixture
  const sessions: CollabSession[] = []

  beforeAll(async () => {
    hub = new MemoryHub()
    api = await createTestApi(hubTransport(hub) as never)
    const storage = hub.storage()
    const catalog = new PrismaCatalog(api.prisma)
    storage.catalog.resolveAccess = (...args) => catalog.resolveAccess(...args)
    storage.catalog.listFiles = async (projectId) => {
      const files = await api.prisma.file.findMany({
        where: { projectId },
        select: { id: true, path: true, kind: true },
      })
      return files
    }
    collab = await startCollabServer({
      port: 0,
      storage,
      logger: pino({ level: 'silent' }),
      config: {
        tokenSecret: config.collabTokenSecret,
        allowedOrigins: new Set([ORIGIN]),
        compactionIntervalMs: 60_000,
        snapshotIntervalMs: 300_000,
        maxPendingUpdates: 500,
      },
    })
  })

  afterEach(async () => {
    await Promise.all(sessions.splice(0).map((session) => session.destroy()))
    await waitFor(() => collab.rooms.activeRooms === 0)
  })

  afterAll(async () => {
    await collab.close()
    await api.close()
  })

  async function connect(): Promise<CollabSession> {
    const response = await api.app.inject(
      as(fixture.owner, {
        method: 'POST',
        url: `/rooms/${fixture.roomId}/collab-token`,
        payload: { projectId: fixture.projectId },
      }),
    )
    expect(COLLAB_TOKEN_AUDIENCE).toBe('collab')
    const { token } = response.json<{ token: string }>()
    return connectToProject(fixture.projectId, token)
  }

  async function connectToProject(projectId: string, token: string): Promise<CollabSession> {
    const session = await createCollabSession({
      serverUrl: `ws://127.0.0.1:${collab.port}/collab`,
      projectId,
      getToken: async () => token,
      offline: false,
      webSocket: OriginWebSocket as never,
      disableBroadcastChannel: true,
    })
    sessions.push(session)
    await waitFor(() => session.provider.synced)
    return session
  }

  const text = (session: CollabSession, id: string): string =>
    (session.files.get(id) as Y.Text | undefined)?.toString() ?? ''

  it('shares edits between a guest room host and a second guest', async () => {
    const base = '/api/v1/guest/rooms'
    const host = await api.app.inject({ method: 'POST', url: base, payload: { displayName: 'Host' } })
    expect(host.statusCode).toBe(201)
    const { room, accessToken } = host.json<{
      room: { id: string; projectId: string; file: { id: string } }; accessToken: string
    }>()
    const visitor = await api.app.inject({
      method: 'POST', url: `${base}/${room.id}/join`, payload: { displayName: 'Visitor' },
    })
    expect(visitor.statusCode).toBe(201)
    const connectGuest = async (access: string) => {
      const response = await api.app.inject({
        method: 'POST', url: `${base}/${room.id}/collab-token`, headers: { authorization: `Bearer ${access}` },
      })
      expect(response.statusCode).toBe(200)
      return connectToProject(room.projectId, response.json<{ token: string }>().token)
    }
    const first = await connectGuest(accessToken)
    const second = await connectGuest(visitor.json<{ accessToken: string }>().accessToken)
    const initial = text(second, room.file.id)
    expect(initial).toContain('Hello, CodeSync!')
    first.files.get(room.file.id)?.insert(0, '// shared edit\n')
    await waitFor(() => text(second, room.file.id) === `// shared edit\n${initial}`)
  })

  it('shows template content to the first client, using an API-issued token', async () => {
    fixture = await createRoomFixture(api)
    const session = await connect()
    await waitFor(() => text(session, fixture.fileId).startsWith('print('))
    expect(session.tree.get(fixture.fileId)?.path).toBe('main.py')
  })

  it('syncs a restore to a connected editor, including a file deleted since', async () => {
    fixture = await createRoomFixture(api)
    const session = await connect()
    await waitFor(() => text(session, fixture.fileId).startsWith('print('))
    const added = await api.app.inject(
      as(fixture.owner, {
        method: 'POST',
        url: `/projects/${fixture.projectId}/files`,
        payload: { path: 'extra.py', content: 'extra' },
      }),
    )
    const extraId = added.json<{ file: { id: string } }>().file.id
    await waitFor(() => text(session, extraId) === 'extra')
    const original = text(session, fixture.fileId)

    const checkpoint = await api.app.inject(
      as(fixture.owner, {
        method: 'POST',
        url: `/projects/${fixture.projectId}/snapshots`,
        payload: { label: 'good state' },
      }),
    )
    const snapshotId = checkpoint.json<{ snapshot: { id: string } }>().snapshot.id

    const logged = hub.updates.get(fixture.projectId)?.length ?? 0
    ;(session.files.get(fixture.fileId) as Y.Text).insert(0, '# broken\n')
    await waitFor(() => (hub.updates.get(fixture.projectId)?.length ?? 0) > logged)
    await api.app.inject(
      as(fixture.owner, {
        method: 'DELETE',
        url: `/projects/${fixture.projectId}/files/${extraId}`,
      }),
    )
    await waitFor(() => !session.tree.has(extraId))

    const restored = await api.app.inject(
      as(fixture.owner, { method: 'POST', url: `/snapshots/${snapshotId}/restore` }),
    )
    expect(restored.statusCode).toBe(200)

    await waitFor(() => text(session, fixture.fileId) === original)
    await waitFor(() => session.tree.get(extraId)?.path === 'extra.py')
    await waitFor(() => text(session, extraId) === 'extra')
  })

  it('delivers a file created through the API to a connected client with its content', async () => {
    fixture = await createRoomFixture(api)
    const session = await connect()
    const response = await api.app.inject(
      as(fixture.owner, {
        method: 'POST',
        url: `/projects/${fixture.projectId}/files`,
        payload: { path: 'util.py', content: 'y = 2\n' },
      }),
    )
    const { id } = response.json<{ file: { id: string } }>().file
    await waitFor(() => text(session, id) === 'y = 2\n' && session.tree.has(id))
  })

  it('exports what a user typed, including edits not yet compacted', async () => {
    fixture = await createRoomFixture(api)
    const session = await connect()
    await waitFor(() => session.files.has(fixture.fileId))
    const file = session.files.get(fixture.fileId) as Y.Text
    file.delete(0, file.length)
    file.insert(0, 'typed live\n')
    await waitFor(() => (hub.updates.get(fixture.projectId)?.length ?? 0) > 1)
    await new Promise((resolve) => setTimeout(resolve, 50))

    const { unzipSync, strFromU8 } = await import('fflate')
    const response = await api.app.inject(
      as(fixture.owner, { method: 'GET', url: `/projects/${fixture.projectId}/export` }),
    )
    expect(strFromU8(unzipSync(response.rawPayload)['main.py'] as Uint8Array)).toBe('typed live\n')
  })

  it('removes a file deleted through the API from connected clients', async () => {
    fixture = await createRoomFixture(api)
    const session = await connect()
    await waitFor(() => session.tree.has(fixture.fileId))
    await api.app.inject(
      as(fixture.owner, {
        method: 'DELETE',
        url: `/projects/${fixture.projectId}/files/${fixture.fileId}`,
      }),
    )
    await waitFor(() => !session.tree.has(fixture.fileId) && !session.files.has(fixture.fileId))
  })

  it('keeps every imported file when collab reconciles during the import', async () => {
    fixture = await createRoomFixture(api)
    const session = await connect()
    const { zipSync, strToU8 } = await import('fflate')
    const entries = Object.fromEntries(
      Array.from({ length: 30 }, (_value, index) => [`f${index}.py`, strToU8(`# ${index}\n`)]),
    )
    await Promise.all(
      Array.from({ length: 3 }, (_value, attempt) =>
        api.app.inject(
          as(fixture.owner, {
            method: 'POST',
            url: `/projects/${fixture.projectId}/files`,
            payload: { path: `extra${attempt}.py`, content: 'x' },
          }),
        ),
      ),
    )
    await api.app.inject(
      as(fixture.owner, {
        method: 'POST',
        url: `/projects/${fixture.projectId}/import`,
        headers: { 'content-type': 'application/zip' },
        payload: Buffer.from(zipSync(entries)),
      }),
    )
    const rows = await api.prisma.file.findMany({
      where: { projectId: fixture.projectId, path: { startsWith: 'f' } },
    })
    expect(rows).toHaveLength(30)
    await waitFor(() => rows.every((row) => text(session, row.id).startsWith('# ')))
  })

  it('disconnects clients when the room is deleted', async () => {
    fixture = await createRoomFixture(api)
    const session = await connect()
    await api.app.inject(as(fixture.owner, { method: 'DELETE', url: `/rooms/${fixture.roomId}` }))
    await waitFor(() => !session.provider.wsconnected)
    await waitFor(() => collab.rooms.activeRooms === 0)
    expect(hub.updates.has(fixture.projectId)).toBe(false)
  })
})
