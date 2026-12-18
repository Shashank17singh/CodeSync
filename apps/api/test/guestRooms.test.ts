import { COLLAB_TOKEN_AUDIENCE, collabTokenClaimsSchema } from '@codesync/shared'
import jwt from 'jsonwebtoken'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { as, config, createRoomFixture, createTestApi, type TestApi } from './helpers.js'

const rooms = '/api/v1/guest/rooms'

describe('guest rooms', () => {
  let api: TestApi

  beforeAll(async () => {
    api = await createTestApi()
  })
  afterAll(() => api.close())

  const create = () =>
    api.app.inject({ method: 'POST', url: rooms, payload: { displayName: 'Recruiter' } })

  it('creates and joins a guest room without an account and issues project-scoped tokens', async () => {
    const created = await create()
    expect(created.statusCode).toBe(201)
    const host = created.json()
    expect(host.room).toMatchObject({ file: { path: 'main.js' } })

    const joined = await api.app.inject({
      method: 'POST',
      url: `${rooms}/${host.room.id}/join`,
      payload: { displayName: 'Second guest' },
    })
    expect(joined.statusCode).toBe(201)
    const guest = joined.json()
    expect(guest.room).toEqual(host.room)

    const token = await api.app.inject({
      method: 'POST',
      url: `${rooms}/${host.room.id}/collab-token`,
      headers: { authorization: `Bearer ${guest.accessToken}` },
    })
    expect(token.statusCode).toBe(200)
    const claims = collabTokenClaimsSchema.parse(jwt.verify(token.json().token, config.collabTokenSecret, {
      audience: COLLAB_TOKEN_AUDIENCE,
    }))
    expect(claims).toMatchObject({ roomId: host.room.id, projectId: host.room.projectId, role: 'editor' })
  })

  it('keeps regular room membership and authorization separate from guest access', async () => {
    const privateRoom = await createRoomFixture(api)
    const regularPublicRoom = (await api.app.inject(as(privateRoom.owner, {
      method: 'POST', url: '/rooms', payload: { name: 'Public project', visibility: 'PUBLIC' },
    }))).json().room
    const host = (await create()).json()

    for (const id of [privateRoom.roomId, regularPublicRoom.id]) {
      const denied = await api.app.inject({
        method: 'POST', url: `${rooms}/${id}/join`, payload: { displayName: 'Guest' },
      })
      expect(denied.statusCode).toBe(404)
    }
    const headers = { authorization: `Bearer ${host.accessToken}` }
    expect((await api.app.inject({ method: 'GET', url: '/api/v1/me', headers })).statusCode).toBe(401)
    expect((await api.app.inject({
      method: 'POST', url: `${rooms}/${privateRoom.roomId}/collab-token`, headers,
    })).statusCode).toBe(404)
  })

  it('refuses new guests and reconnects after a guest room expires', async () => {
    const host = (await create()).json()
    const url = `${rooms}/${host.room.id}`
    await api.prisma.room.update({
      where: { id: host.room.id }, data: { guestExpiresAt: new Date(Date.now() - 1000) },
    })
    expect((await api.app.inject({
      method: 'POST', url: `${url}/join`, payload: { displayName: 'Guest' },
    })).statusCode).toBe(404)
    expect((await api.app.inject({
      method: 'POST', url: `${url}/collab-token`, headers: { authorization: `Bearer ${host.accessToken}` },
    })).statusCode).toBe(404)
  })
})
