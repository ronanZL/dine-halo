import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { demoStaff, type Staff } from '@dinehalo/contracts'
import { messages, type Command, type State, type Result, type Receipt } from '@dinehalo/contracts'

const terminal = sessionStorage.getItem('terminal') ?? 'POS-' + crypto.randomUUID().slice(0, 6)
sessionStorage.setItem('terminal', terminal)
const pendingKey = 'pending-command'
const cashKey = 'pending-bill-commands'
type PendingCash = { command: Extract<Command, { kind: 'payBills' }>; orders: string[] }
function pendingCash(): PendingCash[] {
  return JSON.parse(sessionStorage.getItem(cashKey) ?? '[]')
}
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
  const [actor, setActor] = useState<Staff>(
    () => demoStaff.find((s) => s === sessionStorage.getItem('actor')) ?? demoStaff[0],
  )
  const [approval, approve] = useState<{ id: string; version: number; policy: number; by: Staff }>()
  const policy = query.data?.service
  function assistedBy(order: { id: string; version: number }) {
    return policy?.assistance === 'approval' &&
      approval?.policy === policy.version &&
      approval.id === order.id &&
      approval.version === order.version
      ? approval.by
      : undefined
  }
  const [uncertain, setUncertain] = useState(pending)
  const [checks, setChecks] = useState(pendingCash)
  const pendingBills = checks.flatMap((c) => c.command.billIds)
  const pendingOrders = checks.flatMap((c) => c.orders)
  function storeChecks(next: PendingCash[]) {
    sessionStorage.setItem(cashKey, JSON.stringify(next))
    setChecks(next)
  }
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
    const retry = uncertain ?? checks[0]?.command
    if (lock.current || query.isError || (!input && !retry) || (input && pending())) return
    if (
      input &&
      checks.some(({ command, orders }) => {
        if (input.kind === 'payBills') return input.billIds.some((id) => command.billIds.includes(id))
        if (input.kind === 'assignPending') return input.planId === command.planId
        if (input.kind === 'saveSplit' || input.kind === 'resetSplit')
          return input.targets.some((t) => orders.includes(t.orderId))
        return input.kind === 'closeDay' || ('orderId' in input && orders.includes(input.orderId))
      })
    ) {
      setError('请先核对未决操作')
      return
    }
    lock.current = true
    setBusy(true)
    setError('')
    const command: Command = input
      ? { ...input, ...(policy ? { actor } : {}), terminal, commandId: crypto.randomUUID() }
      : retry!
    if (
      input &&
      'orderId' in input &&
      'version' in input &&
      [
        'add',
        'editPortion',
        'cancelPortion',
        'holdPortion',
        'resumePortion',
        'send',
        'firePortion',
        'endSwap',
        'resolveShared',
      ].includes(input.kind)
    ) {
      const by = assistedBy({ id: input.orderId, version: input.version })
      if (by) Object.assign(command, { assistedBy: by })
    }
    if (input && query.data?.closing && (command.kind === 'cash' || command.kind === 'payBills'))
      command.requireReceipt = true
    try {
      if (command.kind === 'payBills' && input) {
        const orders = query.data?.splits?.find((p) => p.id === command.planId)?.orderIds ?? []
        sessionStorage.setItem(cashKey, JSON.stringify([...checks, { command, orders }]))
      } else if (command.kind !== 'payBills') sessionStorage.setItem(pendingKey, JSON.stringify(command))
      const response = await fetch('/api/commands', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(command),
        signal: AbortSignal.timeout(7000),
      })
      const body: Result = await response.json()
      if (!body.ok && (!body.error || body.error.code === 'UNAVAILABLE')) throw Error()
      if (
        body.ok &&
        (command.kind === 'cash' || command.kind === 'payBills') &&
        command.requireReceipt &&
        body.result.paymentId
      ) {
        // Repeat the same acknowledgement if either HTTP response is lost.
        const ack: Command = {
          kind: 'confirmCash',
          terminal: command.terminal,
          ...(command.actor ? { actor: command.actor } : {}),
          dayId: command.dayId,
          commandId: 'ack-' + command.commandId,
          paymentId: body.result.paymentId,
        }
        const confirmed: Result = await (
          await fetch('/api/commands', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(ack),
            signal: AbortSignal.timeout(7000),
          })
        ).json()
        if (!confirmed.ok && confirmed.error.code !== 'DAY_CLOSED') throw Error()
      }
      sessionStorage.removeItem(pendingKey)
      if (command.kind === 'payBills')
        storeChecks(checks.filter((c) => c.command.commandId !== command.commandId))
      setUncertain(null)
      if (body.ok) {
        approve(undefined)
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
      if (command.kind === 'payBills') setChecks(pendingCash())
      else setUncertain(command)
    } finally {
      await refresh()
      lock.current = false
      setBusy(false)
    }
  }
  return {
    pendingBills,
    pendingOrders,
    pendingCashCommands: [
      ...checks.map((c) => c.command.commandId),
      ...(uncertain?.kind === 'cash' ? [uncertain.commandId] : []),
    ],
    pendingCash: checks[0]?.command,
    actor,
    assistedBy,
    approve,
    switchActor(next: Staff) {
      sessionStorage.setItem('actor', next)
      setActor(next)
      approve(undefined)
      setError('')
    },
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
