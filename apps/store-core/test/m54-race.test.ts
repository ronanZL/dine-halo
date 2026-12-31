import { afterEach, beforeEach, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { Socket } from 'node:net'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import type { IdentityResult, Result, State } from '@dinehalo/contracts'
import { createServer as startCore } from '../src/server.ts'
import { previousMerchant } from '../../../tooling/testing/legacy.ts'
const createServer = previousMerchant(startCore)

type Client = { cookie: string; token: string; employeeId: string; deviceId: string }
const client = (): Client => ({ cookie: '', token: '', employeeId: '', deviceId: '' })
let app: Awaited<ReturnType<typeof createServer>>,
  url: string,
  dbPath: string,
  a: Client,
  b: Client,
  dayId: string
const ownerPin = '0847',
  cashierPin = '0248',
  secondPin = '0397',
  serverPin = '5840'
async function start() {
  app = await createServer({ dbPath, store: true })
  url = await app.listen({ host: '127.0.0.1', port: 0 })
}
async function http(c: Client, path: string, input?: object, approval?: string) {
  return fetch(url + '/api/' + path, {
    headers: {
      'x-store-version': '1',
      authorization: 'Bearer ' + c.token,
      cookie: c.cookie,
      ...(input ? { 'content-type': 'application/json' } : {}),
      ...(approval ? { 'x-approval-id': approval } : {}),
    },
    ...(input ? { method: 'POST', body: JSON.stringify(input) } : {}),
  })
}
async function identity(c: Client, action: string, fields: object = {}) {
  const response = await http(c, 'identity', { v: 1, action, ...fields })
  const data = (await response.json()) as IdentityResult
  if (!data.ok) throw Error(data.error)
  const cookie = response.headers.get('set-cookie')
  if (cookie) c.cookie = cookie.split(';')[0]!
  if (data.token) c.token = data.token
  if (data.session)
    Object.assign(c, { employeeId: data.session.employeeId, deviceId: data.session.deviceId })
  return data
}
const login = (c: Client, pin: string) => identity(c, 'login', { pin })
async function command(c: Client, input: object, approval?: string) {
  return (await http(c, 'commands', input, approval)).json() as Promise<Result>
}
async function ok(c: Client, input: object, approval?: string) {
  const result = await command(c, input, approval)
  if (!result.ok) throw Error(result.error.code)
  return result.result
}
async function state(c = a) {
  const r = await http(c, 'state')
  expect(r.status).toBe(200)
  return r.json() as Promise<State>
}
async function receipt(c: Client, commandId: string) {
  const r = await http(c, 'receipt', { commandId })
  expect(r.status).toBe(200)
  return r.json()
}
const stock = (view: State) => view.stock.find((row) => row.code === 'C12')!.remaining
async function dish(c: Client, tableId = 'A03') {
  const orderId = (await ok(c, { kind: 'seat', dayId, tableId, guests: 2, commandId: randomUUID() }))
    .entityId
  const portionId = (
    await ok(c, {
      kind: 'add',
      dayId,
      orderId,
      version: 1,
      code: 'C12',
      revision: 1,
      choices: ['egg', 'white'],
      commandId: randomUUID(),
    })
  ).portionId!
  return { dayId, orderId, version: 2, portionId }
}
const send = ({ portionId, ...ref }: Awaited<ReturnType<typeof dish>>) => ({
  ...ref,
  kind: 'send',
  portionIds: [portionId],
  commandId: randomUUID(),
})
beforeEach(async () => {
  const root = fileURLToPath(new URL('../../../.local/test/', import.meta.url))
  mkdirSync(root, { recursive: true })
  dbPath = mkdtempSync(root + 'm54-') + '/store.sqlite'
  await start()
  a = client()
  b = client()
  await identity(a, 'setup', { name: 'Pine', newPin: ownerPin, confirm: ownerPin })
  await login(a, ownerPin)
  for (const [name, pin, role] of [
    ['Lee', cashierPin, 'cashier'],
    ['Chen', secondPin, 'cashier'],
    ['Wu', serverPin, 'server'],
  ] as const)
    await identity(a, 'create', {
      name,
      newPin: pin,
      confirm: pin,
      role,
      temporary: false,
      reason: 'training',
      adminPin: ownerPin,
    })
  const { pairCode } = await identity(a, 'issuePair', { name: 'Secondary' })
  await identity(b, 'pair', { code: pairCode })
  await login(b, cashierPin)
  dayId = (await ok(a, { kind: 'openDay', commandId: randomUUID() })).entityId
})
afterEach(async () => {
  await app?.close()
})

it('L01 concurrent independent orders can only debit the last shared portion once', async () => {
  const conn = new Database(dbPath)
  try {
    conn.prepare("UPDATE stock_pools SET remaining=1 WHERE id='general-tso'").run()
  } finally {
    conn.close()
  }
  const first = send(await dish(a)),
    second = send(await dish(b, 'A01'))
  const results = await Promise.all([command(a, first), command(b, second)])
  expect(results.filter((r) => r.ok)).toHaveLength(1)
  expect(results.find((r) => !r.ok)).toMatchObject({
    error: { code: 'STOCK_SHORTAGE', shortage: { remaining: 0, required: 1 } },
  })
  const view = await state()
  expect(stock(view)).toBe(0)
  expect(view.tasks).toHaveLength(1)
  expect(view.orders.filter((o) => o.check)).toHaveLength(1)
})
it('L01 both devices see the hold and simultaneous fire commits one command and one kitchen task', async () => {
  const ref = await dish(a)
  await ok(a, { ...ref, kind: 'holdPortion', commandId: randomUUID() })
  const before = await state(b)
  expect(before.orders[0]?.portions[0]?.heldAt).toBeTruthy()
  const fire = { ...ref, kind: 'firePortion', version: 3 }
  const results = await Promise.all([a, b].map((c) => command(c, { ...fire, commandId: randomUUID() })))
  expect(results.filter((r) => r.ok)).toHaveLength(1)
  expect(results.find((r) => !r.ok)).toMatchObject({ error: { code: 'VERSION_CONFLICT' } })
  const after = await state()
  expect(stock(after)).toBe(stock(before) - 1)
  expect(after.tasks).toHaveLength(1)
  expect(after.orders[0]?.check?.due).toBe(1295)
})
it('L02 D06 concurrent cash, lost response, worker restart and a different cashier checking the original', async () => {
  await ok(b, send(await dish(b)))
  const order = (await state(b)).orders[0]!
  const cash = {
    kind: 'cash',
    dayId,
    orderId: order.id,
    version: order.version,
    checkId: order.check!.id,
    tendered: 1500,
    requireReceipt: true,
  }
  await login(a, secondPin)
  const clients = [{ ...a }, { ...b }]
  const commands = clients.map(() => ({ ...cash, commandId: randomUUID() }))
  // Drop the response bodies and retain only the HTTP outcome to identify the winner.
  const responses = await Promise.all(clients.map((c, i) => http(c, 'commands', commands[i])))
  expect(responses.map((r) => r.status).sort()).toEqual([200, 409])
  await Promise.all(responses.map((r) => r.body?.cancel()))
  const winner = responses.findIndex((r) => r.status === 200)
  const original = clients[winner]!
  const paid = commands[winner]!
  await app.close()
  await start()
  await login(a, ownerPin)
  await login(b, serverPin)
  expect((await http(original, 'receipt', { commandId: paid.commandId })).status).toBe(401)
  expect((await http(b, 'receipt', { commandId: paid.commandId })).status).toBe(403)
  const checked = await receipt(a, paid.commandId)
  expect(checked).toMatchObject({
    ok: true,
    status: 'committed',
    actor: original.employeeId,
    terminal: 'POS-' + original.deviceId,
    result: { change: 205 },
  })
  await login(b, winner === 0 ? cashierPin : secondPin)
  expect(await receipt(b, paid.commandId)).toEqual(checked)
  expect((await command(b, paid)).ok).toBe(false)
  const after = await state()
  expect(after.orders[0]?.payment).toMatchObject({
    paid: 1295,
    tendered: 1500,
    change: 205,
    collectedBy: original.employeeId,
  })
  expect(after.closing?.pending).toHaveLength(1)
  expect(after.audit.filter((row) => row.kind === 'cash' && row.outcome === 'success')).toHaveLength(1)
})
it.each(['revokeDevice', 'update'] as const)(
  'D06 lost payment followed by %s preserves collector and records a separate verifier',
  async (action) => {
    await ok(b, send(await dish(b)))
    const order = (await state(b)).orders[0]!
    const cash = {
      kind: 'cash',
      dayId,
      orderId: order.id,
      version: order.version,
      checkId: order.check!.id,
      tendered: 1500,
      commandId: randomUUID(),
    }
    const response = await http(b, 'commands', cash)
    expect(response.status).toBe(200)
    await response.body?.cancel()
    const fields =
      action === 'revokeDevice'
        ? { deviceId: b.deviceId }
        : { employeeId: b.employeeId, name: 'Lee', role: 'server' }
    await identity(a, action, { ...fields, adminPin: ownerPin, reason: 'training' })
    const query = { commandId: cash.commandId }
    expect((await http(b, 'receipt', query)).status).toBe(401)
    expect((await http(b, 'commands', cash)).status).toBe(401)
    if (action === 'update') {
      await login(b, cashierPin)
      expect((await http(b, 'receipt', query)).status).toBe(403)
    } else {
      await expect(login(b, cashierPin)).rejects.toThrow('UNPAIRED')
    }
    const checked = await receipt(a, cash.commandId)
    expect(checked).toMatchObject({
      status: 'committed',
      actor: b.employeeId,
      terminal: 'POS-' + b.deviceId,
      result: { change: 205 },
    })
    expect((await command(a, cash)).ok).toBe(false)
    const before = await state()
    expect(before.closing?.pending).toHaveLength(1)
    const verify = {
      kind: 'confirmCash',
      dayId,
      paymentId: checked.result.paymentId,
      commandId: randomUUID(),
    }
    await ok(a, verify)
    await ok(a, verify)
    const after = await state()
    expect(after.closing?.pending).toHaveLength(0)
    expect(after.orders[0]?.payment).toMatchObject({
      paid: 1295,
      change: 205,
      collectedBy: b.employeeId,
    })
    expect(after.tasks).toEqual(before.tasks)
    expect(stock(after)).toBe(stock(before))
    for (const [kind, operator] of [
      ['cash', b],
      ['confirmCash', a],
    ] as const) {
      expect(after.audit.filter((row) => row.kind === kind && row.outcome === 'success')).toMatchObject([
        { actor: operator.employeeId, terminal: 'POS-' + operator.deviceId },
      ])
    }
  },
)
it('D05 approved command replays after restart without reauthorizing or double-consuming the grant', async () => {
  const initial = await state()
  const input = {
    kind: 'settings',
    commandId: randomUUID(),
    version: 0,
    revision: 1,
    reason: 'policy',
    data: { ...initial.settings![0]!.data, approvalMode: 'strict' },
  }
  const startApproval = await http(a, 'approval', {
    action: 'begin',
    route: 'command',
    input,
    scopes: ['manager'],
  })
  const { id } = (await startApproval.json()) as { id: string }
  expect((await http(a, 'approval', { action: 'verify', id, pin: ownerPin })).status).toBe(200)
  const success = await ok(a, input, id)
  await app.close()
  await start()
  await login(a, ownerPin)
  expect(await receipt(a, input.commandId)).toMatchObject({
    ok: true,
    status: 'committed',
    result: success,
  })
  expect(await ok(a, input)).toEqual(success)
  expect(await command(a, { ...input, reason: 'different' })).toMatchObject({
    error: { code: 'COMMAND_MISMATCH' },
  })
  expect(
    (await state()).audit.filter((e) => e.commandId === input.commandId && e.outcome === 'success'),
  ).toHaveLength(1)
  const conn = new Database(dbPath, { readonly: true })
  try {
    expect(
      conn
        .prepare(
          "SELECT count(*) AS n FROM identity_audit WHERE action='approval:manager' AND success=1",
        )
        .get(),
    ).toEqual({ n: 1 })
  } finally {
    conn.close()
  }
})
it('D07 L03 dropped WebSocket and pre-submit interruption: only an explicit original-ID retry commits', async () => {
  const socket = Object.defineProperty(new Socket(), 'remoteAddress', { value: '127.0.0.1' })
  const ws = await app.injectWS('/api/events?v=1', {
    socket,
    headers: { host: 'localhost', cookie: b.cookie },
  })
  const first = once(ws, 'message')
  ws.send(b.token)
  expect(String((await first)[0])).toBe('refresh')
  const closed = once(ws, 'close')
  ws.close()
  await closed
  const cmd = send(await dish(b))
  const before = await state(b)
  await app.close()
  await expect(http(b, 'commands', cmd)).rejects.toThrow()
  await start()
  await login(b, cashierPin)
  expect(await receipt(b, cmd.commandId)).toEqual({ ok: true, status: 'absent' })
  expect(stock(await state(b))).toBe(stock(before))
  const sent = await ok(b, cmd)
  expect(await receipt(b, cmd.commandId)).toMatchObject({ ok: true, status: 'committed', result: sent })
  await login(a, cashierPin)
  expect((await http(b, 'state')).status).toBe(401)
  expect((await http(b, 'receipt', { commandId: cmd.commandId })).status).toBe(401)
  expect(await receipt(a, cmd.commandId)).toMatchObject({
    ok: true,
    status: 'committed',
    result: sent,
    terminal: 'POS-' + b.deviceId,
  })
  expect((await state(a)).tasks).toHaveLength(1)
})
