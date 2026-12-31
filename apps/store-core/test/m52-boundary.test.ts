import { beforeEach, afterEach, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { Socket } from 'node:net'
import { fileURLToPath } from 'node:url'
import type { IdentityResult, Result, State, WorkBoard } from '@dinehalo/contracts'
import { initialize } from '../src/platform/database.ts'
import { createServer as startCore } from '../src/server.ts'
import { previousMerchant } from '../../../tooling/testing/legacy.ts'
const createServer = previousMerchant(startCore)
import { demoMenu } from '@dinehalo/pricing'
import { localMinute } from '@dinehalo/domain-primitives'

let app: Awaited<ReturnType<typeof createServer>>
const owner = { cookie: '', token: '' }
const employee = { cookie: '', token: '' }
const pin = '0847'
const admin = { adminPin: pin, reason: 'training' }
const version = { 'x-store-version': '1' }
const headers = (client = owner) => ({
  ...version,
  cookie: client.cookie,
  authorization: 'Bearer ' + client.token,
})
beforeEach(async () => {
  const root = fileURLToPath(new URL('../../../.local/test/', import.meta.url))
  mkdirSync(root, { recursive: true })
  const dbPath = mkdtempSync(root + 'm52-') + '/store.sqlite'
  // Simulate upgrading an existing store. Never initialize demo transactions in store mode.
  await (await initialize(dbPath)).destroy()
  app = await createServer({ dbPath, store: true })
  owner.cookie = owner.token = employee.cookie = employee.token = ''
})
afterEach(async () => {
  await app?.close()
})

async function identity(action: string, fields: object = {}, client = owner) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/identity',
    headers: headers(client),
    payload: { v: 1, action, ...fields },
  })
  const result = res.json<IdentityResult>()
  if (!result.ok) throw Error(result.error)
  const cookie = res.cookies[0]
  if (cookie) {
    expect(cookie.path).toMatch(/^\/(?:api\/?|)$/)
    expect(cookie.httpOnly).toBe(true)
    client.cookie = cookie.name + '=' + cookie.value
  }
  if (result.token) client.token = result.token
  return result
}
async function login() {
  await identity('setup', { name: 'Pine', newPin: pin, confirm: pin })
  return (await identity('login', { pin })).session!
}
async function pair(role: 'server' | 'cashier' = 'server') {
  await identity('create', {
    ...admin,
    name: 'Lee',
    newPin: '0258',
    confirm: '0258',
    role,
    temporary: false,
  })
  const { pairCode } = await identity('issuePair', { name: 'Secondary' })
  await identity('pair', { code: pairCode }, employee)
  return (await identity('login', { pin: '0258' }, employee)).session!
}
const managerPin = '3962',
  cashierPin = '0274'
async function station(role: 'manager' | 'cashier') {
  const value = role === 'manager' ? managerPin : cashierPin
  await identity('create', {
    ...admin,
    name: role,
    newPin: value,
    confirm: value,
    role,
    temporary: false,
  })
  const { pairCode } = await identity('issuePair', { name: role })
  const client = { cookie: '', token: '' }
  await identity('pair', { code: pairCode }, client)
  const session = (await identity('login', { pin: value }, client)).session!
  return { ...client, ...session }
}
const post = (client: typeof owner, path: string, payload: object) =>
  app.inject({ url: '/api/' + path, method: 'POST', headers: headers(client), payload })
const begin = async (client: typeof owner, input: object, scopes = ['manager']) => {
  const response = await post(client, 'approval', { action: 'begin', route: 'command', input, scopes })
  expect(response.statusCode, response.body).toBe(200)
  return response.json<{ id: string }>().id
}
const verify = (client: typeof owner, id: string, value: string) =>
  post(client, 'approval', { action: 'verify', id, pin: value })
async function approve(client: typeof owner, input: object, value: string, scopes = ['manager']) {
  const id = await begin(client, input, scopes)
  expect((await verify(client, id, value)).statusCode).toBe(200)
  return id
}
const cmd = (kind: string, data: object = {}) => ({ commandId: randomUUID(), kind, ...data })
async function seated() {
  const dayId = (await ok(cmd('openDay'))).entityId
  const orderId = (await ok(cmd('seat', { dayId, tableId: 'A03', guests: 2 }), employee)).entityId
  const ref = { dayId, orderId }
  const add = cmd('add', { ...ref, version: 1, code: 'C12', choices: ['egg', 'white'], revision: 1 })
  return { ref, add }
}

const state = async (client = owner) => {
  const res = await app.inject({ url: '/api/state', headers: headers(client) })
  expect(res.statusCode).toBe(200)
  return res.json<State>()
}
const command = (payload: object, client = owner, grant = '') =>
  app.inject({
    method: 'POST',
    url: '/api/commands',
    headers: { ...headers(client), 'x-approval-id': grant },
    payload,
  })
async function ok(payload: object, client = owner, grant = '') {
  const result = (await command(payload, client, grant)).json<Result>()
  if (!result.ok) throw Error(JSON.stringify(result.error))
  return result.result
}
it('D01 D08 rejects obsolete clients, unpaired or unauthenticated access and mismatched origin', async () => {
  const open = { kind: 'openDay', commandId: randomUUID() }
  for (const request of [
    { url: '/api/state' },
    { url: '/api/settings/history' },
    { url: '/api/commands', method: 'POST' as const, payload: open },
    { url: '/api/approval', method: 'POST' as const, payload: { action: 'begin' } },
    { url: '/api/audit', method: 'POST' as const, payload: {} },
    { url: '/api/receipt', method: 'POST' as const, payload: { commandId: open.commandId } },
    { url: '/api/contact', method: 'POST' as const, payload: { action: 'search', phone: '5550100' } },
  ]) {
    expect.soft((await app.inject(request)).statusCode).toBe(409)
    expect.soft((await app.inject({ ...request, headers: version })).statusCode).toBe(401)
  }
  await login()
  for (const invalid of [{ origin: 'https://other.invalid' }, { host: 'other.invalid' }]) {
    expect(
      (await app.inject({ url: '/api/state', headers: { ...headers(), ...invalid } })).statusCode,
    ).toBe(403)
  }
  for (const missing of [
    { cookie: '' },
    { authorization: '' },
    { authorization: 'Bearer ' + randomUUID() },
  ]) {
    expect(
      (await app.inject({ url: '/api/state', headers: { ...headers(), ...missing } })).statusCode,
    ).toBe(401)
  }
  for (const claim of [
    { actor: 'Demo Lin' },
    { terminal: 'POS-01' },
    { approvedBy: 'Demo Chen' },
    { restock: { approvedBy: 'Demo Chen' } },
  ]) {
    expect((await command({ ...open, ...claim })).statusCode).toBe(403)
  }
  expect((await state()).days).toEqual([])
})
it('D01 A03 D05 protects business reads and commands, replays a successful command once and rechecks roles', async () => {
  const session = await login()
  const staff = await pair()
  const open = { kind: 'openDay', commandId: randomUUID() }
  expect((await command(open, employee)).statusCode).toBe(403)
  const first = await ok(open)
  expect(await ok(open)).toEqual(first)
  const dayId = first.entityId
  const seat = { commandId: randomUUID(), kind: 'seat', dayId, guests: 2, tableId: 'A03' }
  const orderId = (await ok(seat, employee)).entityId
  const add = {
    commandId: randomUUID(),
    kind: 'add',
    dayId,
    orderId,
    version: 1,
    code: 'C12',
    revision: 1,
    choices: ['egg', 'white'],
  }
  await ok(add, employee)
  const portionIds = (await state(employee)).orders[0]!.portions.map((p) => p.id)
  const send = { commandId: randomUUID(), kind: 'send', dayId, orderId, version: 2, portionIds }
  const sent = await ok(send, employee)
  expect(await ok(send, employee)).toEqual(sent)
  const view = await state(employee)
  expect(view.audit).toEqual([])
  expect(view.settings).toBeUndefined()
  expect(view.catalog.draft).toBeNull()
  expect(view.orders[0]?.server).toBe(staff.employeeId)
  expect(view.tasks).toHaveLength(1)
  const order = view.orders[0]!
  const cash = {
    kind: 'cash',
    commandId: randomUUID(),
    dayId,
    orderId,
    version: order.version,
    checkId: order.check!.id,
    tendered: 1500,
  }
  expect((await command(cash, employee)).statusCode).toBe(403)
  expect((await state()).orders[0]?.payment).toBeNull()
  const receipt = await ok(cash)
  expect(receipt.change).toBe(205)
  // Even a client that omits requireReceipt cannot opt out of cash verification.
  expect((await state()).closing?.pending).toMatchObject([{ commandId: cash.commandId, paid: 1295 }])
  expect(await ok(cash)).toEqual(receipt)
  expect((await command({ ...cash, tendered: 1600 })).json()).toMatchObject({
    ok: false,
    error: { code: 'COMMAND_MISMATCH' },
  })
  expect(
    (await app.inject({ url: '/api/settings/history', headers: headers(employee) })).statusCode,
  ).toBe(403)
  const management = await state()
  expect(management.orders[0]?.payment).toMatchObject({
    collectedBy: session.employeeId,
    paid: 1295,
    change: 205,
  })
  expect(
    management.audit.filter((a) => a.commandId === cash.commandId && a.outcome === 'success'),
  ).toHaveLength(1)
  expect(
    management.audit.filter((a) => a.commandId === open.commandId && a.outcome === 'success'),
  ).toMatchObject([{ actor: session.employeeId }])
  expect(management.audit.filter((a) => a.commandId === send.commandId)).toMatchObject([
    { actor: staff.employeeId },
  ])
  await identity('disable', { ...admin, employeeId: staff.employeeId })
  expect((await command(send, employee)).statusCode).toBe(401)
  expect((await state()).tasks).toHaveLength(1)
})
it('A02 hides sealed reports and management history while cashiers can open the next batch', async () => {
  await login()
  await pair('cashier')
  const dayId = (await ok({ kind: 'openDay', commandId: randomUUID() }, employee)).entityId
  const close = { kind: 'closeDay', commandId: randomUUID(), dayId }
  expect((await command(close, employee)).statusCode).toBe(403)
  await ok(close)
  expect((await state()).days[0]?.report).toMatchObject({ net: 0 })
  const next = (await ok({ kind: 'openDay', commandId: randomUUID() }, employee)).entityId
  const view = await state(employee)
  expect(view.days).toMatchObject([{ id: next, report: null }])
  expect(view.audit).toEqual([])
  expect(view.settings).toBeUndefined()
  expect(view.capabilities?.pickup).toBe(true)
})

function wsContext(cookie: string) {
  const socket = Object.defineProperty(new Socket(), 'remoteAddress', { value: '127.0.0.1' })
  return { socket, headers: { host: 'localhost', origin: 'http://localhost', cookie } }
}
it('I06 sends a replacement notice only after a successful login and refuses the old token', async () => {
  await login()
  await pair()
  const ws = await app.injectWS('/api/events?v=1', wsContext(owner.cookie))
  try {
    const first = once(ws, 'message')
    ws.send(owner.token)
    expect(String((await first)[0])).toBe('refresh')
    const events: string[] = []
    ws.on('message', (m) => events.push(String(m)))
    await expect(identity('login', { pin: '0000' }, employee)).rejects.toThrow('PIN_INVALID')
    await state(owner)
    expect(events).toEqual([])
    const closed = once(ws, 'close')
    await identity('login', { pin }, employee)
    await closed
    expect(events).toEqual(['session-replaced'])
    expect((await app.inject({ url: '/api/state', headers: headers(owner) })).statusCode).toBe(401)
    expect((await command({ kind: 'openDay', commandId: randomUUID() }, owner)).statusCode).toBe(401)
    await state(employee)
  } finally {
    ws.terminate()
  }
})

async function configure(data: object) {
  const s = await state()
  const config = cmd('settings', {
    version: s.settings![0]!.version,
    revision: s.catalog.revision,
    data: { ...s.settings![0]!.data, ...data },
    reason: 'training',
  })
  await ok(config, owner, await approve(owner, config, pin))
}

it('A02 A08 a cashier delivers a paid reservation without manager data or plaintext contacts', async () => {
  await login()
  await pair('cashier')
  const zone = 'America/New_York'
  const now = new Date()
  await configure({ cutoff: (Number(localMinute(now, zone).slice(11, 13)) + 12) % 24 })
  const dayId = (await ok(cmd('openDay'), employee)).entityId
  const phone = '2125550138'
  const token = (await post(employee, 'contact', { action: 'seal', phone })).json().token
  const reservation = {
    name: 'Pine',
    source: 'phone',
    due: localMinute(new Date(now.getTime() + 1200000), zone),
    token,
  }
  const offer = (await state(employee)).menu.find((p) => p.code === 'D12')!
  const { entityId: orderId, portionId } = await ok(
    cmd('quick', {
      dayId,
      mode: 'toGo',
      code: 'D12',
      revision: offer.revision,
      basis: offer.basis,
      choices: [],
      reservation,
    }),
    employee,
  )
  const ref = { orderId, dayId }
  const { checkId } = await ok(cmd('send', { ...ref, version: 1, portionIds: [portionId] }), employee)
  const { paymentId } = await ok(cmd('cash', { ...ref, version: 2, checkId, tendered: 2000 }), employee)
  await ok(cmd('confirmCash', { dayId, paymentId }), employee)
  const masked = JSON.stringify(await state(employee))
  expect(masked).not.toContain(phone)
  expect(masked).not.toContain(token)
  const board = async () => (await post(owner, 'kitchen', { action: 'board' })).json<WorkBoard>().items
  expect(await board()).toHaveLength(1)
  expect(
    (await command(cmd('pickup', { ...ref, version: 3, step: 'ready' }), employee)).json().error.code,
  ).toBe('PICKUP_BLOCKED')
  for (const operation of [
    { action: 'work', step: 'complete' },
    { action: 'pack', checked: true },
  ]) {
    const work = (await board())[0]!
    const response = await post(owner, 'kitchen', {
      ...operation,
      commandId: randomUUID(),
      workId: work.id,
      version: work.version,
    })
    expect(response.statusCode, response.body).toBe(200)
  }
  for (const [version, step] of [
    [3, 'ready'],
    [4, 'collect'],
  ] as const)
    await ok(cmd('pickup', { ...ref, version, step }), employee)
  expect((await state()).orders[0]?.collection?.collected).toBeTruthy()
  expect((await command(cmd('closeDay', { dayId }), employee)).statusCode).toBe(403)
  await ok(cmd('closeDay', { dayId }))
})

it.each(['relaxed', 'tiered', 'strict'])(
  'A04 %s actual server and manager enforce price changes, shortages and full return',
  async (approvalMode) => {
    await login()
    await pair()
    const manager = await station('manager')
    await configure({ approvalMode })
    const adjust = cmd('adjust', {
      pool: 'general-tso',
      version: 1,
      amount: 1,
      mode: 'set',
      reason: 'count',
    })
    await ok(adjust, manager, await approve(manager, adjust, managerPin))
    const { ref, add: baseAdd } = await seated()
    const menu = (await state(employee)).menu
    const add = { ...baseAdd, basis: menu.find((o) => o.code === 'C12')!.basis }
    const portionId = (await ok(add, employee)).portionId
    const spare = (await ok({ ...add, commandId: randomUUID(), version: 2 }, employee)).portionId
    const tea = (
      await ok(
        cmd('add', {
          ...ref,
          version: 3,
          code: 'T01',
          revision: 1,
          basis: menu.find((o) => o.code === 'T01')!.basis,
          choices: [],
        }),
        employee,
      )
    ).portionId
    const send = (portionIds: unknown[]) => cmd('send', { ...ref, version: 4, portionIds })
    expect((await command(send([portionId, spare, tea]), employee)).json().error.code).toBe(
      'STOCK_SHORTAGE',
    )
    expect((await state()).tasks).toHaveLength(0)
    expect((await state()).orders[0]?.check).toBeNull()
    const { checkId } = await ok(send([portionId, tea]), employee)
    const original = await state()
    expect(original.tasks).toHaveLength(2)
    expect(original.orders[0]?.check?.due).toBe(1545)
    const stock = async () => (await state()).stock.find((p) => p.code === 'C12')?.remaining
    expect(await stock()).toBe(0)
    const edit = (version: number, choices?: string[], reason?: string) =>
      cmd('editPortion', { ...ref, version, portionId, seatNo: 1, choices, reason })
    await ok(edit(5), employee)
    expect((await state()).tickets).toHaveLength(0)
    for (const [version, soup, rice, due] of [
      [6, 'hot', 'white', 1545],
      [7, 'hot', 'fried', 1695],
      [8, 'egg', 'white', 1545],
    ] as const) {
      const choices = [soup, rice]
      expect((await command(edit(version, choices), employee)).json().error.code).toBe('REASON_REQUIRED')
      const input = edit(version, choices, 'requested')
      let id = ''
      if (approvalMode === 'strict' || (approvalMode === 'tiered' && version === 8)) {
        expect((await command(input, employee)).json().error.code).toBe('APPROVAL_REQUIRED')
        id = await approve(employee, input, managerPin)
      }
      await ok(input, employee, id)
      expect((await state()).orders[0]?.check).toMatchObject({ id: checkId, due })
      expect(await stock()).toBe(0)
    }
    const cancel = cmd('cancelPortion', { ...ref, version: 9, portionId, reason: 'returned' })
    for (const [unprepared, reason, code] of [
      [false, 'made', 'NOT_UNPREPARED'],
      [true, ' ', 'RESTOCK_REASON_REQUIRED'],
    ] as const) {
      const input = { ...cancel, commandId: randomUUID(), restock: { unprepared, reason } }
      const id = await approve(employee, input, managerPin, ['manager', 'restock'])
      expect((await command(input, employee, id)).json().error.code).toBe(code)
      expect(await stock()).toBe(0)
    }
    if (approvalMode !== 'relaxed')
      expect((await command(cancel, employee)).json().error.code).toBe('APPROVAL_REQUIRED')
    await ok(
      cancel,
      employee,
      approvalMode === 'relaxed' ? '' : await approve(employee, cancel, managerPin),
    )
    expect(await stock()).toBe(0)
    const after = await state()
    expect(after.orders[0]?.check?.due).toBe(250)
    expect(after.orders[0]?.portions.find((p) => p.id === spare)?.status).toBe('unsent')
    expect(after.tasks).toEqual(original.tasks)
    expect(after.tickets).toHaveLength(4)
    await ok(cmd('cancelPortion', { ...ref, version: 10, portionId: spare }), employee)
    const last = cmd('cancelPortion', { ...ref, version: 11, portionId: tea, reason: 'departing' })
    await ok(last, employee, approvalMode === 'relaxed' ? '' : await approve(employee, last, managerPin))
    const empty = await state()
    expect(empty.orders[0]?.check).toMatchObject({ id: checkId, due: 0 })
    expect(empty.dining?.sessions).toHaveLength(1)
    const leave = cmd('cancelSent', { ...ref, version: 12, reason: 'departed' })
    expect((await command(leave, employee)).json().error.code).toBe('APPROVAL_REQUIRED')
    await ok(leave, employee, await approve(employee, leave, managerPin))
    expect((await state()).dining?.sessions).toHaveLength(0)
    const kitchen = (await state(manager)).closing!.kitchen!
    expect(kitchen.notices.length).toBeGreaterThan(0)
    expect((await state(employee)).closing?.kitchen).toBeUndefined()
    expect((await command(cmd('closeDay', { dayId: ref.dayId }), manager)).json().error.code).toBe(
      'KITCHEN_PENDING',
    )
    await ok(cmd('closeDay', { dayId: ref.dayId, kitchenReview: kitchen.token }), manager)
    expect((await state()).days[0]?.report).toMatchObject({ orders: 0, net: 0 })
  },
)

it('A05 A10 A11 I07 binds late lunch to the initiating device and preserves the disabled approver', async () => {
  await login()
  const server = await pair()
  const manager = await station('manager')
  const menu = demoMenu()
  menu.lunchHours = '* 00:00-24:00'
  const activate = cmd('activate', { revision: 1, menu, reason: 'lunch' })
  await ok(activate, owner, await approve(owner, activate, pin))
  const { ref, add } = await seated()
  const offer = (await state(employee)).menu.find((o) => o.code === 'C12')!
  const portionIds = [
    (await ok({ ...add, revision: offer.revision, basis: offer.basis }, employee)).portionId,
  ]
  const s = await state()
  const h = Number(
    new Intl.DateTimeFormat('en', { timeZone: menu.zone, hour: 'numeric', hourCycle: 'h23' }).format(
      new Date(),
    ),
  )
  const settings = cmd('settings', {
    version: s.settings![0]!.version,
    revision: s.catalog.revision,
    reason: 'end lunch',
    data: { ...s.settings![0]!.data, lunchHours: h < 12 ? '* 18:00-19:00' : '* 03:00-04:00' },
  })
  await ok(settings, owner, await approve(owner, settings, pin))
  const send = cmd('send', {
    ...ref,
    version: 2,
    portionIds,
    scope: JSON.stringify([ref.dayId, ref.orderId, 2, portionIds]),
    reason: 'honor lunch',
  })
  expect((await command(send, employee)).json().error.code).toBe('LATE')
  const stale = await approve(employee, send, managerPin)
  await identity('logout', {}, employee)
  await identity('login', { pin: '0258' }, employee)
  expect((await command(send, employee, stale)).json().error.code).toBe('APPROVAL_REQUIRED')
  const id = await begin(employee, send)
  expect((await verify(manager, id, managerPin)).statusCode).toBe(409)
  expect((await verify(employee, id, managerPin)).statusCode).toBe(200)
  expect((await state(manager)).tasks).toHaveLength(0)
  await ok(send, employee, id)
  expect((await identity('status', {}, employee)).session?.employeeId).toBe(server.employeeId)
  await identity('disable', { ...admin, employeeId: manager.employeeId })
  const history = await post(owner, 'audit', {
    order: ref.orderId,
    day: ref.dayId,
    employee: manager.employeeId,
    terminal: server.deviceId,
  })
  expect(history.json().rows).toContainEqual(
    expect.objectContaining({
      actor: expect.stringContaining(server.employeeId),
      approver: expect.stringContaining(manager.employeeId),
      reason: 'honor lunch',
      action: 'send',
    }),
  )
  expect((await state()).orders[0]?.check?.due).toBe(1295)
})

it.each(['owner', 'manager'])(
  'A02 A09 %s settings, menu, availability, stock and table mode require current privileges',
  async (role) => {
    await login()
    await pair('cashier')
    const client = role === 'owner' ? owner : await station('manager')
    const credential = role === 'owner' ? pin : managerPin
    const s = await state(client)
    const menu = demoMenu()
    const activate = cmd('activate', { revision: s.catalog.revision, menu, reason: 'new menu' })
    const maintenance = async (input: object) => {
      expect((await command(input, employee)).statusCode).toBe(403)
      expect((await command(input, client)).json().error.code).toBe('APPROVAL_REQUIRED')
      await ok(input, client, await approve(client, input, credential))
    }
    await maintenance(activate)
    const current = await state(client)
    await maintenance(
      cmd('adjust', { pool: 'general-tso', version: 1, amount: 3, mode: 'set', reason: 'count' }),
    )
    expect((await state()).stock.find((p) => p.code === 'C12')?.remaining).toBe(3)
    await maintenance(
      cmd('override', {
        channel: 'store',
        target: 'C12',
        amount: null,
        minutes: 30,
        remove: false,
        revision: current.catalog.revision,
        reason: 'pause',
      }),
    )
    expect((await state()).menu.find((o) => o.code === 'C12')?.blocked).toBeTruthy()
    const table = cmd('clearMode', { mode: 'auto', version: s.dining!.version })
    expect((await command(table, employee)).statusCode).toBe(403)
    await ok(table, client)
    const dayId = (await ok(cmd('openDay'), employee)).entityId
    const previous = await state(client)
    const data = {
      ...previous.settings![0]!.data,
      defaultRate: 8500,
      zone: 'America/Chicago',
      cutoff: 6,
      approvalMode: 'strict',
    }
    const config = cmd('settings', {
      version: previous.settings![0]!.version,
      revision: previous.catalog.revision,
      data,
      reason: 'new rules',
    })
    await maintenance(config)
    const stale = { ...config, commandId: randomUUID() }
    expect(
      (await command(stale, client, await approve(client, stale, credential))).json().error.code,
    ).toBe('VERSION_CONFLICT')
    expect((await state()).store).toMatchObject({
      zone: previous.store.zone,
      cutoff: previous.store.cutoff,
      approvalMode: 'strict',
    })
    expect((await post(employee, 'audit', {})).statusCode).toBe(403)
    expect(
      (
        await post(employee, 'identity', {
          action: 'update',
          v: 1,
          ...admin,
          role: 'manager',
          employeeId: 'dummy',
          name: 'Lee',
        })
      ).statusCode,
    ).toBe(403)
    await ok(cmd('closeDay', { dayId }), client)
    await ok(cmd('openDay'), employee)
    expect((await state()).store).toMatchObject({ zone: data.zone, cutoff: data.cutoff })
    const history = await app.inject({ url: '/api/settings/history', headers: headers(client) })
    expect(history.json().rows[0]).toMatchObject({
      reason: 'new rules',
      data: { defaultRate: 8500, zone: data.zone },
    })
  },
)

it('A06 A07 requires manager verification again after assisted full return, even for self approval', async () => {
  await login()
  await pair()
  const manager = await station('manager')
  await ok(cmd('servicePolicy', { ...(await state()).service, assistance: 'approval' }))
  const { ref, add } = await seated()
  const portionId = (await ok(add, employee)).portionId
  await ok(cmd('send', { ...ref, version: 2, portionIds: [portionId] }), employee)
  const cancel = cmd('cancelPortion', { ...ref, version: 3, portionId, reason: 'returned' })
  const assistance = await approve(manager, cancel, '0258', ['assistance'])
  expect((await command(cancel, manager, assistance)).json().error.code).toBe('APPROVAL_REQUIRED')
  const id = await approve(manager, cancel, managerPin, ['assistance', 'manager'])
  await ok(cancel, manager, id)
  expect((await state()).orders[0]?.check?.due).toBe(0)
  const leave = cmd('cancelSent', { ...ref, version: 4, reason: 'departed' })
  for (const grant of ['', id])
    expect((await command(leave, manager, grant)).json().error.code).toBe('APPROVAL_REQUIRED')
  const fresh = await approve(manager, leave, managerPin)
  await ok(leave, manager, fresh)
  expect((await state()).dining!.sessions).toHaveLength(0)
  const rows = (await post(manager, 'audit', { order: ref.orderId, outcome: 'success' })).json().rows
  expect(rows).toContainEqual(
    expect.objectContaining({
      action: 'cancelSent',
      actor: expect.stringContaining(manager.employeeId),
      approver: expect.stringContaining(manager.employeeId),
    }),
  )
})

it('A01 A03 A11 I07 rechecks a split payment after demotion and freezes collector and service credit', async () => {
  await login()
  const server = await pair()
  const counter = await station('cashier')
  const manager = await station('manager')
  const { ref, add } = await seated()
  const { dayId, orderId } = ref
  const portionIds = [(await ok(add, employee)).portionId]
  await ok(cmd('send', { ...ref, version: 2, portionIds }), employee)
  const split = cmd('saveSplit', {
    dayId,
    targets: [{ orderId, version: 3 }],
    confirm: true,
    bills: [{ portionIds: [] }, { portionIds: [] }],
    rules: [{ method: 'equal', portionIds, targets: [{ bill: 0 }, { bill: 1 }] }],
  })
  expect((await command(split, employee)).statusCode).toBe(403)
  await ok(split, counter)
  const plan = (await state(counter)).splits![0]!
  const pay = cmd('payBills', {
    dayId,
    planId: plan.id,
    quote: plan.quote,
    billIds: plan.bills.map((b) => b.id),
    tendered: 1500,
  })
  const change = (role: string) =>
    identity('update', { ...admin, name: 'cashier', employeeId: counter.employeeId, role })
  await change('server')
  expect((await command(pay, counter)).statusCode).toBe(401)
  expect((await identity('login', { pin: cashierPin }, counter)).session?.role).toBe('server')
  expect((await command(pay, counter)).statusCode).toBe(403)
  expect((await state()).settlements).toEqual([])
  await change('cashier')
  await identity('login', { pin: cashierPin }, counter)
  const paid = await ok(pay, counter)
  await ok(cmd('confirmCash', { dayId, paymentId: paid.paymentId }), counter)
  const before = await state(manager)
  expect(before.orders[0]?.server).toBe(server.employeeId)
  expect(before.audit.filter((r) => r.commandId === pay.commandId)).toMatchObject([
    { actor: counter.employeeId },
  ])
  const clear = before.dining!.sessions.map(({ sessionId, version }) => ({ sessionId, version }))
  await ok(cmd('closeDay', { dayId, clear, revision: before.closing!.revision }), manager)
  const closed = await state(manager)
  expect(closed.days[0]?.report).toMatchObject({ net: 1295, metrics: { payments: 1, checks: 2 } })
  for (const employeeId of [counter.employeeId, server.employeeId])
    await identity('disable', { ...admin, employeeId })
  const after = await state()
  expect(after.days).toEqual(closed.days)
  expect(after.settlements).toEqual(closed.settlements)
  expect(after.orders).toEqual(closed.orders)
  for (const client of [owner, manager]) {
    const history = await post(client, 'audit', {
      day: dayId,
      order: orderId,
      employee: counter.employeeId,
      terminal: counter.deviceId,
      outcome: 'success',
    })
    expect(history.json().rows).toContainEqual(
      expect.objectContaining({
        action: 'payBills',
        actor: expect.stringContaining(counter.employeeId),
      }),
    )
    const changes = (await post(client, 'audit', { employee: counter.employeeId })).json().rows
    expect(changes).toContainEqual(
      expect.objectContaining({
        action: 'update',
        reason: 'training',
        changes: expect.stringMatching(/cashier.*→.*server/),
      }),
    )
  }
})

it.each([
  ['direct', 'open'],
  ['receiver', 'approval'],
  ['manager', 'owner'],
])(
  'A07 enforces %s handoff and %s assistance without changing operator',
  async (handoff, assistance) => {
    await login()
    const server = await pair()
    const counter = await station('cashier')
    const manager = await station('manager')
    await ok(cmd('servicePolicy', { ...(await state()).service, handoff, assistance }), manager)
    const { ref, add } = await seated()
    if (assistance === 'open') await ok(add, counter)
    else {
      expect((await command(add, counter)).json().error.code).toBe(
        assistance === 'owner' ? 'FORBIDDEN' : 'APPROVAL_REQUIRED',
      )
      if (assistance === 'approval') {
        const id = await begin(counter, add, ['assistance'])
        expect((await verify(counter, id, cashierPin)).statusCode).toBe(403)
        expect((await verify(counter, id, '0258')).statusCode).toBe(200)
        await ok(add, counter, id)
      } else await ok({ ...add, commandId: randomUUID() }, employee)
    }
    const s = await state()
    const { sessionId, version, orderVersion } = s.dining!.sessions[0]!
    const transfer = cmd('handoff', {
      dayId: ref.dayId,
      policyVersion: s.service!.version,
      server: counter.employeeId,
      targets: [{ sessionId, version, orderVersion }],
    })
    let grant = ''
    if (handoff !== 'direct') {
      expect((await command(transfer, employee)).json().error.code).toBe('APPROVAL_REQUIRED')
      grant = await begin(employee, transfer, [handoff!])
      expect(
        (await verify(employee, grant, handoff === 'receiver' ? managerPin : cashierPin)).statusCode,
      ).toBe(403)
      expect((await state()).orders[0]?.server).toBe(server.employeeId)
      expect(
        (await verify(employee, grant, handoff === 'receiver' ? cashierPin : managerPin)).statusCode,
      ).toBe(200)
    }
    await ok(transfer, employee, grant)
    const after = await state()
    expect(after.orders[0]?.server).toBe(counter.employeeId)
    expect(after.orders[0]?.portions[0]?.enteredBy).toBe(
      assistance === 'owner' ? server.employeeId : counter.employeeId,
    )
    expect(
      after.audit.filter((a) => a.commandId === transfer.commandId && a.outcome === 'success'),
    ).toMatchObject([{ actor: server.employeeId }])
  },
)

it('D01 D08 subscriptions require a paired device and valid first token, then close on forced logout', async () => {
  await login()
  const staff = await pair()
  const path = '/api/events?v=1'
  const legacyClosed = Promise.withResolvers<number>()
  await app.injectWS('/api/events', wsContext(employee.cookie), {
    onInit: (ws) => ws.once('close', legacyClosed.resolve),
  })
  expect(await legacyClosed.promise).toBe(1008)
  const bad = await app.injectWS(path, wsContext(employee.cookie))
  const badClose = once(bad, 'close')
  const messages: string[] = []
  bad.on('message', (m) => messages.push(String(m)))
  bad.send(owner.token)
  await badClose
  expect(messages).toEqual([])
  const ws = await app.injectWS(path, wsContext(employee.cookie))
  try {
    const first = once(ws, 'message')
    ws.send(employee.token)
    expect(String((await first)[0])).toBe('refresh')
    const closed = once(ws, 'close')
    const notice: string[] = []
    ws.on('message', (m) => notice.push(String(m)))
    await identity('forceLogout', { ...admin, employeeId: staff.employeeId })
    await closed
    expect(notice).toEqual(['session-revoked'])
    expect((await app.inject({ url: '/api/state', headers: headers(employee) })).statusCode).toBe(401)
  } finally {
    ws.terminate()
  }
})
