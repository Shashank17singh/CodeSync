import type { CollabSession } from '@codesync/collab-client'
import { useEffect, useState, useSyncExternalStore, type FormEvent } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { Button, buttonClass, ErrorNotice, Field, Loading } from '../../components/ui'
import { guestRoomApi } from '../../lib/api'
import { EditorPane } from '../workspace/EditorPane'
import { useCollabSession, useConnection } from '../workspace/hooks'

interface GuestAdmission {
  accessToken: string
  room: {
    id: string
    expiresAt: string
    projectId: string
    file: { id: string; path: string }
  }
}

const GUEST_SESSION_KEY = 'codesync:guest-room'
const noop = (): void => undefined

function savedAdmission(roomId: string | undefined): GuestAdmission | null {
  if (!roomId) return null
  try {
    const saved = JSON.parse(sessionStorage.getItem(GUEST_SESSION_KEY) ?? 'null') as GuestAdmission | null
    return saved?.room.id === roomId && Date.parse(saved.room.expiresAt) > Date.now() ? saved : null
  } catch {
    return null
  }
}

function GuestEditor({ session, fileId }: { session: CollabSession; fileId: string }) {
  const peers = useSyncExternalStore(session.presence.subscribe, session.presence.getPeers)
  const connection = useConnection(session)
  const [synced, setSynced] = useState(session.provider.synced)

  useEffect(() => {
    const sync = (ready: boolean): void => setSynced(ready)
    session.provider.on('sync', sync)
    setSynced(session.provider.synced)
    return () => session.provider.off('sync', sync)
  }, [session])

  return (
    <>
      <p role="status" className="text-sm text-muted">
        {connection === 'connected' && synced
          ? `${peers.length + 1} in this room`
          : 'Connecting to the shared editor…'}
      </p>
      <div className="h-[55dvh] min-h-64 overflow-hidden rounded-lg border border-line">
        <EditorPane
          session={session}
          fileId={synced ? fileId : null}
          readOnly={!synced || connection !== 'connected'}
          peers={peers}
          markers={[]}
          onEditor={noop}
          onGlyphClick={noop}
          onRunKey={noop}
        />
      </div>
    </>
  )
}

function GuestWorkspace({ admission, onLeave }: { admission: GuestAdmission; onLeave: () => void }) {
  const { room, accessToken } = admission
  const { session, failed, fatalCode } = useCollabSession(room.id, room.projectId, accessToken)
  const [copyStatus, setCopyStatus] = useState('')
  const shareLink = `${location.origin}/guest/${room.id}`

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(shareLink)
      setCopyStatus('Join link copied.')
    } catch {
      setCopyStatus('Copy the room ID to share it.')
    }
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-5xl flex-col gap-4 px-4 py-6 sm:px-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-medium text-ink">Guest room</h1>
          <p className="mt-1 text-sm text-muted">Share this room to edit {room.file.path} together.</p>
        </div>
        <Link to="/guest" className={buttonClass('ghost')} onClick={onLeave}>Leave room</Link>
      </div>
      <section aria-label="Share guest room" className="flex flex-wrap items-end gap-3 rounded-lg border border-line bg-surface p-4">
        <Field label="Room ID" readOnly value={room.id} className="min-w-0 flex-1 font-mono" />
        <Button onClick={() => void copy()}>Copy join link</Button>
        {copyStatus && <p role="status" className="basis-full text-sm text-muted">{copyStatus}</p>}
      </section>
      {failed || fatalCode !== null ? (
        <ErrorNotice error="This guest room is unavailable or has expired." />
      ) : session ? (
        <GuestEditor key={room.id} session={session} fileId={room.file.id} />
      ) : (
        <Loading label="Opening the shared editor…" />
      )}
      <p className="text-sm text-muted">Guest rooms expire after 24 hours. Sign in to run code or keep a workspace.</p>
    </main>
  )
}

export function GuestPage() {
  const { roomId } = useParams()
  const [query] = useSearchParams()
  const [admission, setAdmission] = useState(() => savedAdmission(roomId))
  const [displayName, setDisplayName] = useState('')
  const [roomInput, setRoomInput] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const navigate = useNavigate()
  const joining = Boolean(roomId) || query.get('mode') === 'join'

  if (roomId && admission?.room.id === roomId) {
    return <GuestWorkspace admission={admission} onLeave={() => {
      setAdmission(null)
      try {
        sessionStorage.removeItem(GUEST_SESSION_KEY)
      } catch {
        // No stored session to clear when storage is blocked.
      }
    }} />
  }

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const id = (roomInput ?? roomId ?? '').trim()
    if (joining && !id) {
      setError('Enter a room ID.')
      return
    }
    setError(null)
    setBusy(true)
    try {
      const room = await guestRoomApi<GuestAdmission>(joining ? `/${encodeURIComponent(id)}/join` : '', {
        displayName: displayName.trim() || 'Guest',
      })
      try {
        sessionStorage.setItem(GUEST_SESSION_KEY, JSON.stringify(room))
      } catch {
        // Storage is optional. The current tab can still use the session in memory.
      }
      setAdmission(room)
      await navigate(`/guest/${room.room.id}`, { replace: true })
    } catch (problem) {
      setError(problem)
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="flex min-h-dvh items-center justify-center p-4">
      <section className="flex w-full max-w-lg flex-col gap-5 rounded-lg border border-line bg-surface p-6">
        <div>
          <h1 className="text-2xl font-medium text-ink">Try CodeSync as a guest</h1>
          <p className="mt-2 text-sm text-muted">Open a room with a starter file and collaborate in real time.</p>
        </div>
        <nav aria-label="Guest room options" className="grid gap-2 sm:grid-cols-2">
          <Link to="/guest?mode=create" aria-current={!joining ? 'page' : undefined} className={buttonClass(!joining ? 'primary' : 'secondary')}>
            Create Guest Room
          </Link>
          <Link to="/guest?mode=join" aria-current={joining ? 'page' : undefined} className={buttonClass(joining ? 'primary' : 'secondary')}>
            Join with Room ID
          </Link>
        </nav>
        <form onSubmit={submit} className="flex flex-col gap-3">
          <Field label="Display name (optional)" maxLength={40} placeholder="Guest" value={displayName} onChange={(event) => setDisplayName(event.target.value)} />
          {joining && <Field label="Room ID" required maxLength={36} value={roomInput ?? roomId ?? ''} onChange={(event) => setRoomInput(event.target.value)} />}
          <ErrorNotice error={error} />
          <Button type="submit" variant="primary" disabled={busy}>
            {joining ? 'Join Guest Room' : 'Create Guest Room'}
          </Button>
        </form>
        <p className="text-sm text-muted">Have a private room invitation? <Link to="/login" className="underline">Sign in</Link> to use it.</p>
      </section>
    </main>
  )
}
