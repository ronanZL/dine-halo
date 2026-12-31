import { lookup } from './identity/ReceiptLookup.tsx'
import { useApproval } from './identity/ApprovalPrompt.tsx'
import { commandReview, type Preview } from './identity/review.ts'
import { useStation } from './identity/Station.tsx'
import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { demoStaff, mayInitiateCommand, type Staff } from '@dinehalo/contracts'
import { messages, type Command, type State, type Result, type Receipt } from '@dinehalo/contracts'

const demoTerminal = sessionStorage.getItem('terminal') ?? 'POS-' + crypto.randomUUID().slice(0, 6)
sessionStorage.setItem('terminal', demoTerminal)

type PendingCash = { command: Extract<Command, { kind: 'payBills' }>; orders: string[] }
// Real stations retain submitted commands across browser restarts. The device and
// employee suffix isolates retries. Login and approval credentials never enter this journal.
function journal(key: string) {
  return key.includes(':') ? localStorage : sessionStorage
}
function pendingCash(cashKey: string): PendingCash[] {
  return JSON.parse(journal(cashKey).getItem(cashKey) ?? '[]')
}
type Input<C = Command> = C extends Command ? Omit<C, 'commandId' | 'terminal' | 'actor'> : never
function payload(command: Command, secure: boolean) {
  if (!secure) return JSON.stringify(command)
  return JSON.stringify(command, (key, value) =>
    ['terminal', 'actor', 'approvedBy', 'confirmedBy', 'assistedBy'].includes(key) ? undefined : value,
  )
}
function pending(pendingKey: string): Command | null {
  return JSON.parse(journal(pendingKey).getItem(pendingKey) ?? 'null')
}
async function read(
  signal: AbortSignal,
  access: (path: string, init?: RequestInit) => Promise<Response>,
): Promise<State> {
  const response = await access('/api/state', {
    signal: AbortSignal.any([signal, AbortSignal.timeout(4500)]),
  })
  if (response.status === 423) throw Error('blind')
  if (!response.ok) throw Error('offline')
  return response.json()
}
export function useStore(disconnected = false) {
  const station = useStation()
  const terminal = station?.session.deviceId ?? demoTerminal
  const scope = station ? ':' + terminal + ':' + station.session.employeeId : ''
  const baseKey = 'pending-command' + scope
  const role = station?.session.role
  // Keep the original journal intact across demotions. Lower roles need a
  // separate slot. On promotion drain accessible slots before accepting input.
  const keys = role ? [baseKey, baseKey + ':cashier', baseKey + ':server'] : [baseKey]
  function readJournal() {
    const entries = keys.map((key) => ({ key, command: pending(key) }))
    const restricted: string[] = []
    let active: (typeof entries)[number] | undefined
    for (const entry of entries) {
      if (!entry.command) continue
      if (role && !mayInitiateCommand(role, entry.command.kind)) restricted.push(entry.command.commandId)
      else active ??= entry
    }
    return {
      restricted,
      pendingKey: active?.key ?? (restricted.length ? baseKey + ':' + role : baseKey),
      uncertain: active?.command ?? null,
    }
  }
  const cashKey = 'pending-bill-commands' + scope
  const access = station?.access ?? window.fetch.bind(window)
  const query = useQuery({
    queryKey: ['store'],
    queryFn: ({ signal }) => read(signal, access),
    refetchInterval: 5000,
    retry: false,
    networkMode: 'always',
  })
  const blind = query.error?.message === 'blind'
  const offline = (!blind && query.isError) || disconnected
  const mustUnlock = useRef(false)
  useEffect(() => {
    if (!station) return
    if (offline) mustUnlock.current = true
    else if (mustUnlock.current) station.lock()
  }, [station, offline])
  const approvalFlow = useApproval(query.data, offline)
  const refresh = query.refetch
  const lock = useRef(false)
  const [absent, markAbsent] = useState('')
  const [change, setChange] = useState<number>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [actor, setActor] = useState<Staff>(
    () =>
      station?.session.employeeId ??
      demoStaff.find((s) => s === sessionStorage.getItem('actor')) ??
      demoStaff[0],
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
  const [{ uncertain, pendingKey, restricted }, reloadJournal] = useState(readJournal)
  const [checks, setChecks] = useState(() => pendingCash(cashKey))
  const pendingBills = checks.flatMap((c) => c.command.billIds)
  const pendingOrders = checks.flatMap((c) => c.orders)
  function storeChecks(next: PendingCash[]) {
    journal(cashKey).setItem(cashKey, JSON.stringify(next))
    setChecks(next)
  }
  const [recovered, setRecovered] = useState<{ command: Command; receipt: Receipt }>()
  useEffect(() => {
    if (station) return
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
  }, [refresh, station])
  async function submit(input?: Input, keepOpen = false, preview: Preview = {}) {
    const retry = uncertain ?? (role === 'server' ? undefined : checks[0]?.command)
    if (lock.current || offline || (!input && !retry) || (input && pending(pendingKey))) return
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
    approvalFlow.clear()
    setError('')
    const command: Command = input
      ? { ...input, ...(station || policy ? { actor } : {}), terminal, commandId: crypto.randomUUID() }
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
    const bodyText = payload(command, !!station)
    const previewKey = 'pending-review:' + terminal + ':' + actor + ':' + command.commandId
    let known: Receipt | undefined
    let dispatched = false
    try {
      if (station && !input) {
        if (command.actor !== actor || command.terminal !== terminal) {
          setError('没有操作权限')
          return
        }
        const status = await lookup(access, command.commandId, bodyText)
        markAbsent('')
        if (!station.current()) return
        if (
          status.status === 'committed' &&
          status.actor === actor &&
          status.terminal === 'POS-' + terminal
        )
          known = status.result
        else if (status.status === 'absent') {
          if (absent !== command.commandId) {
            markAbsent(command.commandId)
            return
          }
          preview = JSON.parse(localStorage.getItem(previewKey) ?? '{}')
        } else {
          setError(
            status.status === 'denied'
              ? '没有操作权限'
              : status.status === 'conflict'
                ? messages.COMMAND_MISMATCH
                : '仍未核实，请稍后重查',
          )
          return
        }
      }
      const review =
        station && !known && query.data
          ? commandReview(command, query.data, actor, bodyText, preview)
          : undefined
      const approvalId = review ? await approvalFlow.request(review) : undefined
      if (review && (!approvalId || !station?.current())) return
      let body: Result
      if (known) body = { ok: true, result: known }
      else {
        if (station && input && (preview.manager || preview.amount !== undefined))
          localStorage.setItem(previewKey, JSON.stringify(preview))
        if (command.kind === 'payBills' && input) {
          const orders = query.data?.splits?.find((p) => p.id === command.planId)?.orderIds ?? []
          journal(cashKey).setItem(cashKey, JSON.stringify([...checks, { command, orders }]))
        } else if (command.kind !== 'payBills')
          journal(pendingKey).setItem(pendingKey, JSON.stringify(command))
        dispatched = true
        const response = await access('/api/commands', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(approvalId ? { 'X-Approval-Id': approvalId } : {}),
          },
          body: bodyText,
          signal: AbortSignal.timeout(7000),
        })
        if (station && (response.status === 401 || response.status >= 500)) throw Error()
        body = await response.json()
        if (!body.ok && (!body.error || body.error.code === 'UNAVAILABLE')) throw Error()
      }
      if (
        body.ok &&
        ((command.kind === 'takePayment' && command.method === 'cash') ||
          ((command.kind === 'cash' || command.kind === 'payBills') && command.requireReceipt)) &&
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
          await access('/api/commands', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: payload(ack, !!station),
            signal: AbortSignal.timeout(7000),
          })
        ).json()
        if (!confirmed.ok && confirmed.error.code !== 'DAY_CLOSED') throw Error()
      }
      if (pending(pendingKey)?.commandId === command.commandId)
        journal(pendingKey).removeItem(pendingKey)
      if (station) localStorage.removeItem(previewKey)
      if (command.kind === 'payBills')
        storeChecks(checks.filter((c) => c.command.commandId !== command.commandId))
      reloadJournal(readJournal())
      if (body.ok) {
        if (station && !station.current()) return
        if (
          station &&
          !keepOpen &&
          ['send', 'firePortion', 'moveTable', 'mergeTables'].includes(command.kind)
        )
          station.complete(command.kind)
        if (command.kind === 'pickup' && command.step === 'collect') station?.complete('pickup')
        if (
          (command.kind === 'cash' ||
            command.kind === 'payBills' ||
            (command.kind === 'takePayment' && command.method === 'cash')) &&
          station?.locks('cash')
        )
          setChange(body.result.change ?? 0)
        approve(undefined)
        if (!input) setRecovered({ command, receipt: body.result })
        return body.result
      }
      const shortage = body.error.shortage
      setError(
        (station && body.error.code === 'APPROVAL_REQUIRED'
          ? '请重新申请批准'
          : station && body.error.code === 'FORBIDDEN'
            ? '没有操作权限'
            : messages[body.error.code]) +
          (body.error.kitchen ? ' · ' + body.error.kitchen : '') +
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
      if (station && known) setError('仍未核实，请稍后重查')
      if (station && !dispatched && !known) {
        setError('无法保存待核记录，已暂停提交')
        return
      }
      if (command.kind === 'payBills') setChecks(pendingCash(cashKey))
      else reloadJournal(readJournal())
    } finally {
      if (!station || station.current()) await refresh()
      lock.current = false
      setBusy(false)
    }
  }
  return {
    station,
    blind,
    access,
    change,
    pendingBills,
    pendingOrders,
    pendingCashCommands: [
      ...checks.map((c) => c.command.commandId),
      ...(uncertain?.kind === 'cash' ||
      (uncertain?.kind === 'takePayment' && uncertain.method === 'cash')
        ? [uncertain.commandId]
        : []),
    ],
    handoffIds:
      role === 'server' ? [...restricted, ...checks.map((c) => c.command.commandId)] : restricted,
    pendingCash: role === 'server' ? undefined : checks[0]?.command,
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
    approvalFlow,
    error:
      error ||
      (approvalFlow.failure
        ? approvalFlow.failure === 'UNAVAILABLE'
          ? '主机失联'
          : '批准申请未通过，请核对权限和业务内容'
        : ''),
    clear: () => {
      approvalFlow.clear()
      setError('')
    },
    uncertain,
    recovered,
    offline,
    absent,
    refresh,
    submit,
  }
}
export type Store = ReturnType<typeof useStore>
