import { useCallback, useEffect, useRef, useState } from 'react'
import type { IdentityInput, IdentityResult } from '@dinehalo/contracts'
export type Snapshot = Extract<IdentityResult, { ok: true }>
export type Failure =
  Extract<IdentityResult, { ok: false }> | { ok: false; error: 'SESSION_REPLACED'; retryAfterMs?: never }
type Command<T> = T extends IdentityInput ? Omit<T, 'v'> : never
export type Action = Command<IdentityInput>
type Issue = Pick<Snapshot, 'recoveryCode' | 'pairCode' | 'temporaryPins'>

async function request(action: Action, token?: string): Promise<IdentityResult> {
  try {
    const response = await fetch('/api/identity', {
      method: 'POST',
      cache: 'no-store',
      credentials: 'same-origin',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        'X-Command-Id': crypto.randomUUID(),
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
      body: JSON.stringify({ v: 1, ...action } satisfies IdentityInput),
      signal: AbortSignal.timeout(10000),
    })
    const result: IdentityResult = await response.json()
    if (result?.ok === true || (result?.ok === false && typeof result.error === 'string')) return result
  } catch {
    /* Never echo credentials or transport diagnostics. */
  }
  return { ok: false, error: 'UNAVAILABLE' }
}

export function useIdentity(store = false, dashboard = false) {
  const [events] = useState(() => new EventTarget())
  const connected = useRef(false)
  const [disconnected, pause] = useState(false)
  const [view, setView] = useState<Snapshot>()
  const [issue, setIssue] = useState<Issue>()
  const [error, setError] = useState<Failure>()
  const [remaining, setRemaining] = useState(0)
  const [pending, setPending] = useState(false)
  const [revision, setRevision] = useState(0)
  const token = useRef('')
  const generation = useRef(0)
  const foreground = useRef(false)
  const active = useRef(Date.now())
  const lock = useCallback((problem?: Failure, all = false) => {
    const previous = token.current
    token.current = ''
    pause(false)
    generation.current++
    if (previous && problem?.error !== 'SESSION_REPLACED' && problem?.error !== 'UNAUTHENTICATED')
      void request({ action: all ? 'logoutAll' : 'logout' }, previous)
    foreground.current = false
    setPending(false)
    setRemaining(0)
    setIssue(undefined)
    setRevision((x) => x + 1)
    setError(problem)
    setView(
      (current) =>
        current && {
          ok: true,
          initialized: current.initialized,
          paired: problem?.error === 'UNPAIRED' ? false : current.paired,
          length: current.length,
        },
    )
  }, [])
  const run = useCallback(
    async (action: Action) => {
      if (foreground.current) return
      foreground.current = true
      const turn = ++generation.current
      setPending(true)
      setError(undefined)
      try {
        const result = await request(action, token.current)
        if (turn !== generation.current) return
        if (!result.ok) {
          if (token.current && ['UNAUTHENTICATED', 'UNPAIRED', 'UNAVAILABLE'].includes(result.error))
            lock(result)
          else setError(result)
          return
        }
        if (result.token) token.current = result.token
        if (action.action === 'changePin' || action.action === 'resize') token.current = ''
        if (action.action === 'cancelPair') setIssue(undefined)
        if (result.recoveryCode) setIssue({ recoveryCode: result.recoveryCode })
        if (result.pairCode) setIssue({ pairCode: result.pairCode })
        if (result.temporaryPins) setIssue({ temporaryPins: result.temporaryPins })
        active.current = Date.now()
        setRevision((x) => x + 1)
        if (!token.current) {
          const { initialized, paired, length } = result
          setView({ ok: true, initialized, paired, length })
          return
        }
        const latest =
          action.action === 'status' ? result : await request({ action: 'status' }, token.current)
        if (turn !== generation.current) return
        if (!latest.ok || !latest.session) lock(latest.ok ? undefined : latest)
        else setView(latest)
      } finally {
        if (turn === generation.current) {
          foreground.current = false
          setPending(false)
        }
      }
    },
    [lock],
  )
  useEffect(() => {
    void run({ action: 'status' })
    return () => {
      generation.current++
      foreground.current = false
      token.current = ''
    }
  }, [run])
  const signed = !!view?.session
  const bearer = token.current
  // Keep one authenticated connection across the register and the management screen.
  useEffect(() => {
    if (!store || !signed || !bearer || view?.temporary) return
    let stopped = false
    let socket: WebSocket
    let retry: number
    const current = () => !stopped && token.current === bearer
    function connect() {
      if (!current()) return
      const ws = new WebSocket(location.origin.replace(/^http/, 'ws') + '/api/events?v=1')
      socket = ws
      ws.onopen = () => {
        if (current()) ws.send(bearer)
      }
      ws.onmessage = ({ data }) => {
        if (!current() || ws !== socket) return
        if (data === 'refresh') {
          connected.current = true
          events.dispatchEvent(new Event('refresh'))
        } else if (data === 'session-replaced') {
          lock({ ok: false, error: 'SESSION_REPLACED' })
        } else if (data === 'session-revoked' && !foreground.current) {
          // A successful PIN change can revoke its own token before its one-time response arrives.
          lock({ ok: false, error: 'UNAUTHENTICATED' })
        }
      }
      ws.onclose = () => {
        if (!current() || ws !== socket) return
        connected.current = false
        retry = window.setTimeout(connect, 2000)
      }
    }
    connect()
    return () => {
      stopped = true
      connected.current = false
      window.clearTimeout(retry)
      socket?.close()
    }
  }, [store, signed, bearer, view?.temporary, events, lock])
  const idleLimit = (view?.session?.idleSeconds ?? 300) * 1000
  const onLogin = view?.initialized && view.paired && !signed && !issue
  useEffect(() => {
    if (!onLogin) return
    const refresh = setInterval(async () => {
      if (foreground.current || token.current) return
      const turn = generation.current
      const current = await request({ action: 'status' })
      if (turn !== generation.current || !current.ok) return
      setView((old) => (old?.paired === current.paired && old.length === current.length ? old : current))
    }, 5000)
    return () => clearInterval(refresh)
  }, [onLogin])
  useEffect(() => {
    if (!signed && !issue) return
    let lastTouch = Date.now()
    let lastCheck = lastTouch
    let checking = false
    function activity() {
      if (Date.now() - active.current >= idleLimit) {
        lock()
        return
      }
      active.current = Date.now()
      setRemaining(0)
    }
    function key(e: KeyboardEvent) {
      if (e.key === 'F12') {
        e.preventDefault()
        lock()
      } else activity()
    }
    async function check() {
      if (!token.current || checking || foreground.current) return
      const touch = active.current > lastTouch
      if (!touch && connected.current && !disconnected && Date.now() - lastCheck < 9000) return
      lastCheck = Date.now()
      checking = true
      const turn = generation.current
      if (touch) lastTouch = Date.now()
      const result = await request({ action: touch ? 'touch' : 'status' }, token.current)
      checking = false
      if (turn !== generation.current) return
      if (!result.ok && result.error === 'UNAVAILABLE' && store && !dashboard && !issue) pause(true)
      else if (!result.ok) lock(result)
      else if (disconnected) lock()
      else if (!touch) {
        if (!result.session) lock()
        else setView(result)
      }
    }
    function tick() {
      const left = Math.ceil((active.current + idleLimit - Date.now()) / 1000)
      if (left <= 0) lock()
      else setRemaining(left <= 10 ? left : 0)
    }
    const timer = setInterval(tick, 500)
    const refresh = setInterval(check, 3000)
    document.addEventListener('keydown', key, true)
    document.addEventListener('pointerdown', activity, true)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(timer)
      clearInterval(refresh)
      document.removeEventListener('keydown', key, true)
      document.removeEventListener('pointerdown', activity, true)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [signed, issue, lock, idleLimit, store, dashboard, disconnected])
  return {
    events,
    disconnected,
    view,
    issue,
    error,
    remaining,
    revision,
    pending,
    lock,
    run,
    bearer: token.current,
    logout: () => lock(undefined, true),
    dismiss: () => {
      setIssue(undefined)
      setError(undefined)
    },
  }
}
