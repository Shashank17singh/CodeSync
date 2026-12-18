// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { guestRoomApi } from '../../lib/api'
import { GuestPage } from './GuestPage'

vi.mock('../../lib/api', async (original) => ({
  ...(await original<typeof import('../../lib/api')>()),
  guestRoomApi: vi.fn(),
}))

vi.mock('../workspace/hooks', () => ({
  useCollabSession: () => ({ session: null, fatalCode: null, failed: false }),
  useConnection: () => 'connecting',
}))

const roomId = '11111111-1111-4111-8111-111111111111'
const admission = {
  accessToken: 'guest-token',
  room: {
    id: roomId, expiresAt: new Date(Date.now() + 60_000).toISOString(), projectId: 'project',
    file: { id: 'file', path: 'main.js' },
  },
}

afterEach(() => {
  cleanup()
  sessionStorage.clear()
  vi.clearAllMocks()
})

it.each([
  ['/guest?mode=create', 'Create Guest Room', ''],
  ['/guest?mode=join', 'Join Guest Room', `/${roomId}/join`],
])('opens a room from %s without account credentials', async (path, action, suffix) => {
  vi.mocked(guestRoomApi).mockResolvedValue(admission)
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes><Route path="guest/:roomId?" element={<GuestPage />} /></Routes>
    </MemoryRouter>,
  )
  if (suffix) fireEvent.change(screen.getByLabelText('Room ID'), { target: { value: roomId } })
  fireEvent.click(screen.getByRole('button', { name: action }))

  expect(await screen.findByRole('heading', { name: 'Guest room' })).toBeTruthy()
  expect(guestRoomApi).toHaveBeenCalledWith(suffix, { displayName: 'Guest' })
  expect(screen.getByLabelText('Room ID').getAttribute('value')).toBe(roomId)
})
