import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { messages, type Command, type State, type Result, type Receipt } from '@dinehalo/contracts'

const terminal = sessionStorage.getItem('terminal') ?? 'POS-' + crypto.randomUUID().slice(0, 6)
sessionStorage.setItem('terminal', terminal)
const pendingKey = 'pending-command'
type Input<C = Command> = C extends Command ? Omit<C, 'commandId' | 'terminal'> : never
function pending(): Command | null {
  return JSON.parse(sessionStorage.getItem(pendingKey) ?? 'null')
}
async function read({ signal }: { signal: AbortSignal }): Promise<State> {
  const response = await fetch('/api/state', {
    signal: AbortSignal.any([signal, AbortSignal.timeout(4500)]),
  })
  if (!response.ok) throw Error('offline')
  return response.json()
}
export function useStore() {
  const query = useQuery({
    queryKey: ['store'],
    queryFn: read,
    refetchInterval: 5000,
    retry: false,
    networkMode: 'always',
  })
  const refresh = query.refetch
  const lock = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [uncertain, setUncertain] = useState(pending)
  const [recovered, setRecovered] = useState<{ command: Command; receipt: Receipt }>()
  useEffect(() => {
    let stopped = false
    let timer: number
    let ws: WebSocket
    function connect() {
      ws = new WebSocket(location.origin.replace(/^http/, 'ws') + '/api/events')
      ws.onmessage = () => void refresh()
      ws.onclose = () => {
        if (!stopped) timer = window.setTimeout(connect, 2000)
      }
    }
    connect()
    return () => {
      stopped = true
      window.clearTimeout(timer)
      ws.close()
    }
  }, [refresh])
  async function submit(input?: Input) {
    if (lock.current || query.isError || (!input && !uncertain) || (input && pending())) return
    lock.current = true
    setBusy(true)
    setError('')
    const command: Command = input ? { ...input, terminal, commandId: crypto.randomUUID() } : uncertain!
    try {
      sessionStorage.setItem(pendingKey, JSON.stringify(command))
      const response = await fetch('/api/commands', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(command),
        signal: AbortSignal.timeout(7000),
      })
      const body: Result = await response.json()
      if (!body.ok && (!body.error || body.error.code === 'UNAVAILABLE')) throw Error()
      sessionStorage.removeItem(pendingKey)
      setUncertain(null)
      if (body.ok) {
        if (!input) setRecovered({ command, receipt: body.result })
        return body.result
      }
      const shortage = body.error.shortage
      setError(
        messages[body.error.code] +
          (shortage
            ? ' · ' +
              shortage.codes.join(' / ') +
              ' 需要 ' +
              shortage.required +
              ' 份，余 ' +
              shortage.remaining +
              ' 份'
            : ''),
      )
    } catch {
      setUncertain(command)
    } finally {
      await refresh()
      lock.current = false
      setBusy(false)
    }
  }
  return {
    state: query.data,
    terminal,
    busy,
    error,
    clear: () => setError(''),
    uncertain,
    recovered,
    offline: query.isError,
    refresh,
    submit,
  }
}
export type Store = ReturnType<typeof useStore>
