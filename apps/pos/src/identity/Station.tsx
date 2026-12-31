import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { PinLength, SessionView, State } from '@dinehalo/contracts'
import { activeOrder, useNav, type Page } from '../ui.tsx'
import { preferences } from '../preferences.ts'

type Saved = {
  day: string
  session: SessionView
  page: Page
  orderId?: string | undefined
  dining?: string | undefined
  version?: number | undefined
  fields: Map<string, unknown>
}
const privateDrafts = new Map<string, Saved>()
const en = () => preferences().language === 'en'
export const StationContext = createContext<ReturnType<typeof makeStation> | undefined>(undefined)
export const useStation = () => useContext(StationContext)

function makeStation(
  session: SessionView,
  pinLength: PinLength,
  token: string,
  lock: () => void,
  logout: () => void,
  manage: (target?: 'devices' | 'team' | 'jobs' | 'kitchen') => void,
) {
  const key = session.employeeId
  const fields = new Map<string, unknown>()
  const abort = new AbortController()
  let location: Omit<Saved, 'fields' | 'session'> | undefined
  let restored = false
  let current = true
  let preserve = true
  function access(path: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers)
    headers.set('Authorization', 'Bearer ' + token)
    headers.set('X-Store-Version', '1')
    const signal = init.signal ? AbortSignal.any([init.signal, abort.signal]) : abort.signal
    return fetch(path, { ...init, cache: 'no-store', headers, signal, redirect: 'error' }).then(
      (response) => {
        if (current && response.status === 401) lock()
        return response
      },
    )
  }
  function complete(event: string) {
    if (!current || session.policy?.mode !== 'complete' || !session.policy.events.includes(event)) return
    preserve = false
    lock()
  }
  return {
    session,
    fields,
    pinLength,
    access,
    manage,
    manager: session.role === 'owner' || session.role === 'manager',
    locks: (event: string) =>
      session.policy?.mode === 'complete' && session.policy.events.includes(event),
    lock,
    complete,
    current: () => current,
    logout() {
      if (
        (fields.get('offer') || fields.get('edit') || fields.get('booking')) &&
        !window.confirm(
          en() ? 'Discard your unsaved selections and sign out?' : '放弃未保存的选配并退出？',
        )
      )
        return
      preserve = false
      logout()
    },
    close() {
      current = false
      abort.abort()
      if (!preserve) privateDrafts.delete(key)
      else if (location) privateDrafts.set(key, { ...location, session, fields: new Map(fields) })
      useNav.setState({ page: 'floor', orderId: undefined, guard: undefined })
    },
    remember(state: State, page: Page, orderId?: string) {
      const day = state.days.find((d) => !d.closed)?.id
      for (const [id, draft] of privateDrafts) if (draft.day !== day) privateDrafts.delete(id)
      if (!restored || !current) return
      const order = state.orders.find((o) => o.id === orderId && activeOrder(o))
      location = day
        ? { day, page, orderId: order?.id, dining: order?.sessionId, version: order?.version }
        : undefined
    },
    restore(state: State, decision?: 'continue' | 'discard') {
      const old = privateDrafts.get(key)
      const home = session.role === 'server' ? 'floor' : session.policy?.home
      const fallback = home === 'quick' || home === 'pickup' ? home : 'floor'
      const order = state.orders.find((o) => o.id === old?.orderId && activeOrder(o))
      const offer = old?.fields.get('offer') as State['menu'][number] | undefined
      const edit = old?.fields.get('edit') as { portionId: string; version: number } | undefined
      const valid =
        old &&
        old.day === state.days.find((d) => !d.closed)?.id &&
        old.session.draftId === session.draftId &&
        old.session.deviceId === session.deviceId &&
        old.session.role === session.role &&
        (!old.orderId || (order && order.sessionId === old.dining)) &&
        (!offer ||
          state.menu.some(
            (o) => o.code === offer.code && o.revision === offer.revision && !o.blocked,
          )) &&
        (!edit ||
          order?.portions.some((p) => p.id === edit.portionId && p.status !== 'cancelled' && !p.paid))
      if (valid && order && order.version !== old.version && !decision)
        return { before: old.version, after: order.version, table: order.tableId }
      if (valid && decision !== 'discard') {
        for (const [k, v] of old.fields) fields.set(k, v)
        if (edit && order) fields.set('edit', { ...edit, version: order.version })
      }
      privateDrafts.delete(key)
      useNav.setState({
        page: sessionStorage.getItem('m8:' + session.deviceId + ':' + session.employeeId + '-blind')
          ? 'drawer'
          : valid
            ? old.page
            : fallback,
        orderId: valid ? old.orderId : undefined,
        guard: undefined,
      })
      restored = true
    },
  }
}

export function Station({
  events,
  session,
  pinLength,
  token,
  lock,
  logout,
  manage,
  children,
}: {
  events: EventTarget
  session: SessionView
  pinLength: PinLength
  token: string
  lock: () => void
  logout: () => void
  manage: (target?: 'devices' | 'team' | 'jobs' | 'kitchen') => void
  children: ReactNode
}) {
  const [client] = useState(() => new QueryClient())
  useLayoutEffect(() => {
    const refresh = () => void client.invalidateQueries({ queryKey: ['store'] })
    events.addEventListener('refresh', refresh)
    return () => events.removeEventListener('refresh', refresh)
  }, [events, client])
  const [station] = useState(() => makeStation(session, pinLength, token, lock, logout, manage))
  useLayoutEffect(
    () => () => {
      station.close()
      client.clear()
    },
    [station, client],
  )
  return (
    <StationContext.Provider value={station}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </StationContext.Provider>
  )
}

// Only explicitly named non-payment fields can survive a lock in this tab.
export function useDraft<T>(key: string, initial: T | (() => T)) {
  const station = useStation()
  const state = useState<T>(() =>
    station?.fields.has(key)
      ? (station.fields.get(key) as T)
      : typeof initial === 'function'
        ? (initial as () => T)()
        : initial,
  )
  const value = state[0]
  useLayoutEffect(() => {
    if (!station) return
    station.fields.set(key, value)
    return () => {
      station.fields.delete(key)
    }
  }, [station, key, value])
  return state
}

export function useResume(state: State | undefined, page: Page, orderId?: string) {
  const station = useStation()
  const [ready, setReady] = useState(!station)
  const [conflict, setConflict] = useState<{
    before: number | undefined
    after: number
    table: string | null
  }>()
  useLayoutEffect(() => {
    if (!station || !state) return
    if (ready) {
      station.remember(state, page, orderId)
      return
    }
    const result = station.restore(state)
    if (result) setConflict(result)
    else setReady(true)
  }, [station, ready, state, page, orderId])
  if (ready || !station || !state) return null
  if (!conflict) return <></>
  function resume(decision: 'continue' | 'discard') {
    station!.restore(state!, decision)
    setReady(true)
  }
  return (
    <section className="id-card" role="dialog">
      <h2>
        {conflict.table} · {en() ? 'Order updated' : '订单已有更新'}
      </h2>
      <p>
        {en() ? 'Review the updated order before submitting.' : '提交前请核对最新订单。'} v
        {conflict.before} → v{conflict.after}
      </p>
      <button className="primary" onClick={() => resume('continue')}>
        {en() ? 'Continue editing' : '继续编辑'}
      </button>
      <button className="secondary" onClick={() => resume('discard')}>
        {en() ? 'Discard draft' : '放弃草稿'}
      </button>
    </section>
  )
}
