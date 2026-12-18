import { randomUUID } from 'node:crypto'
import { Prisma } from '@codesync/db'
import { COLLAB_TOKEN_AUDIENCE, COLLAB_TOKEN_TTL_SECONDS } from '@codesync/shared'
import type { FastifyInstance } from 'fastify'
import jwt from 'jsonwebtoken'
import { z } from 'zod'
import type { AppDeps } from '../app.js'
import { ApiError, conflict, notFound } from '../lib/errors.js'
import { templateFiles } from '../lib/templates.js'
import { enforceRateLimits, HOUR, ipKey } from './auth/rateLimit.js'

const ROOM_LIFETIME = 24 * HOUR
const MAX_GUESTS = 20
const GUEST_AUDIENCE = 'codesync-guest-room'
const params = z.object({ id: z.uuid() })
const guestBody = z.object({ displayName: z.string().trim().min(1).max(40) })
const guestClaims = z.object({ sub: z.uuid(), roomId: z.uuid() })
const publicRoute = { config: { public: true } }

async function findGuestRoom(db: Prisma.TransactionClient, id: string) {
  const room = await db.room.findFirst({
    where: { id, visibility: 'PUBLIC', guestExpiresAt: { gt: new Date() }, lockedAt: null },
    select: {
      id: true,
      guestExpiresAt: true,
      projects: {
        where: { name: 'main' },
        select: { id: true, files: { where: { path: 'main.js' }, select: { id: true, path: true } } },
      },
    },
  })
  const project = room?.projects[0]
  const file = project?.files[0]
  if (!room?.guestExpiresAt || !project || !file) throw notFound('Guest room')
  return { id: room.id, expiresAt: room.guestExpiresAt, projectId: project.id, file }
}

function guestIdentity(displayName: string) {
  return { displayName, email: `${randomUUID()}@guest.invalid` }
}

export function registerGuestRoomRoutes(app: FastifyInstance, deps: AppDeps): void {
  const { prisma, bridge, config, limiter } = deps

  function admission(room: Awaited<ReturnType<typeof findGuestRoom>>, userId: string) {
    const accessToken = jwt.sign({ roomId: room.id, exp: Math.floor(room.expiresAt.getTime() / 1000) },
      config.accessTokenSecret, { algorithm: 'HS256', subject: userId, audience: GUEST_AUDIENCE })
    return { room, accessToken }
  }

  app.post('/guest/rooms', publicRoute, async (request, reply) => {
    const { displayName } = guestBody.parse(request.body)
    await enforceRateLimits(limiter, [
      { key: ipKey('guest-create', request.ip), limit: 5, windowMs: HOUR },
      { key: 'rate:guest-create:global', limit: 60, windowMs: HOUR },
    ])
    const id = randomUUID()
    const projectId = randomUUID()
    const files = templateFiles('JAVASCRIPT').map((file) => ({ ...file, id: randomUUID() }))
    const owner = await bridge.withTreeLock(projectId, () => prisma.$transaction(async (tx) => {
      const user = await tx.user.create({ data: guestIdentity(displayName), select: { id: true } })
      await bridge.seedFiles(projectId, files)
      await tx.room.create({ data: {
        id, name: 'Guest room', visibility: 'PUBLIC', template: 'JAVASCRIPT', ownerId: user.id,
        guestExpiresAt: new Date(Date.now() + ROOM_LIFETIME),
        members: { create: { userId: user.id, role: 'EDITOR' } },
        projects: { create: {
          id: projectId, name: 'main', files: { create: files.map(({ id, path }) => ({ id, path })) },
        } },
      } })
      return user
    }))
    return reply.status(201).send(admission(await findGuestRoom(prisma, id), owner.id))
  })

  app.post('/guest/rooms/:id/join', publicRoute, async (request, reply) => {
    const { id } = params.parse(request.params)
    const { displayName } = guestBody.parse(request.body)
    await enforceRateLimits(limiter, [
      { key: ipKey('guest-join', request.ip), limit: 40, windowMs: HOUR },
      { key: 'rate:guest-join:global', limit: 300, windowMs: HOUR },
    ])
    try {
      const joined = await prisma.$transaction(async (tx) => {
        const room = await findGuestRoom(tx, id)
        if (await tx.roomMember.count({ where: { roomId: id } }) >= MAX_GUESTS) {
          throw conflict('guest_room_full', 'This guest room is full')
        }
        const member = await tx.roomMember.create({ data: {
          room: { connect: { id } }, user: { create: guestIdentity(displayName) }, role: 'EDITOR',
        }, select: { userId: true } })
        return admission(room, member.userId)
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
      return reply.status(201).send(joined)
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') {
        throw conflict('guest_join_retry', 'Another guest joined at the same time. Try again.')
      }
      throw error
    }
  })

  app.post('/guest/rooms/:id/collab-token', publicRoute, async (request) => {
    const { id } = params.parse(request.params)
    const unauthorized = new ApiError(401, 'guest_session_expired', 'Rejoin the guest room to continue')
    let claims: z.infer<typeof guestClaims>
    const header = request.headers.authorization
    if (!header?.startsWith('Bearer ')) throw unauthorized
    try {
      claims = guestClaims.parse(jwt.verify(header.slice(7), config.accessTokenSecret, {
        algorithms: ['HS256'], audience: GUEST_AUDIENCE,
      }))
    } catch {
      throw unauthorized
    }
    if (claims.roomId !== id) throw notFound('Guest room')
    await enforceRateLimits(limiter, [
      { key: `rate:guest-collab:${claims.sub}`, limit: 60, windowMs: HOUR },
    ])
    const room = await findGuestRoom(prisma, id)
    const member = await prisma.roomMember.findUnique({
      where: { roomId_userId: { roomId: id, userId: claims.sub } },
      select: { user: { select: { displayName: true } } },
    })
    if (!member) throw notFound('Guest room')
    const expiresIn = Math.min(COLLAB_TOKEN_TTL_SECONDS, Math.floor((room.expiresAt.getTime() - Date.now()) / 1000))
    if (expiresIn < 1) throw notFound('Guest room')
    const token = jwt.sign({ name: member.user.displayName, roomId: id, projectId: room.projectId, role: 'editor' },
      config.collabTokenSecret, {
        algorithm: 'HS256', subject: claims.sub, audience: COLLAB_TOKEN_AUDIENCE, expiresIn,
      })
    return { token, expiresIn }
  })
}
