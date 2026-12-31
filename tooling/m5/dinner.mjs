import { previousMerchant } from '../testing/legacy.ts'
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { basename, join } from 'node:path'
import { clearTimeout, setTimeout } from 'node:timers'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../.local/test/', import.meta.url))

async function serve() {
  const [{ run, phase }] = await once(process, 'message')
  assert.match(run, /^m5-dinner-[a-zA-Z0-9]+$/)
  const { createServer } = await import('../../apps/store-core/dist/server.js')
  const app = await previousMerchant(createServer)({
    dbPath: join(root, run, 'store.sqlite'),
    store: true,
    approvalMode: 'strict',
  })
  // Hold the HTTP request either before dispatch or after commit but before delivery.
  const park = async (request) => {
    if (request.url === '/api/commands' && request.body?.kind === 'closeDay') {
      process.send({ interrupted: phase })
      await new Promise(() => {})
    }
  }
  if (phase === 'before') app.addHook('preHandler', park)
  if (phase === 'after')
    app.addHook('onSend', async (request, reply, payload) => {
      if (reply.statusCode === 200 && request.body?.kind === 'closeDay' && JSON.parse(payload).ok)
        await park(request)
      return payload
    })
  process.once('disconnect', async () => {
    await app.close()
  })
  process.send({ url: await app.listen({ host: '127.0.0.1', port: 0 }) })
}

async function host(run, phase, action) {
  const child = fork(new URL(import.meta.url), [], { windowsHide: true, execArgv: [] })
  const exited = once(child, 'exit')
  const timer = setTimeout(() => child.kill('SIGKILL'), 30000)
  let killed = false
  try {
    const ready = once(child, 'message')
    child.send({ run, phase })
    const [{ url }] = await Promise.race([
      ready,
      exited.then(() => {
        throw Error('Store Core failed to start')
      }),
    ])
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/)
    child.on('message', ({ interrupted }) => {
      if (phase === interrupted) killed = child.kill('SIGKILL')
    })
    await action(url)
    assert.equal(killed, phase !== 'verify')
  } finally {
    if (child.connected) child.disconnect()
    const [code] = await exited
    clearTimeout(timer)
    if (!killed) assert.equal(code, 0)
  }
}

function terminal(pin, role) {
  let cookie, token, actor, device
  async function request(url, route, body) {
    const headers = { 'x-store-version': '1', 'x-command-id': randomUUID() }
    if (cookie) headers.cookie = cookie
    if (token) headers.authorization = 'Bearer ' + token
    if (body) headers['content-type'] = 'application/json'
    const response = await globalThis.fetch(url + '/api/' + route, {
      method: body ? 'POST' : 'GET',
      headers,
      body: JSON.stringify(body),
    })
    const data = await response.json()
    assert.ok(
      response.ok && data.ok !== false,
      (body?.kind ?? body?.action ?? route) + ' ' + (data.error?.code ?? data.error),
    )
    cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie
    return data
  }
  const identity = (url, action, fields) => request(url, 'identity', { v: 1, action, ...fields })
  return {
    identity,
    state: (url) => request(url, 'state'),
    kitchen: (url, action) => request(url, 'kitchen', { action }),
    submit: async (url, input) => (await request(url, 'commands', input)).result,
    async login(url) {
      token = undefined
      const result = await identity(url, 'login', { pin })
      assert.equal(result.session.role, role)
      actor ??= result.session.employeeId
      device ??= result.session.deviceId
      assert.equal(result.session.employeeId, actor)
      assert.equal(result.session.deviceId, device)
      token = result.token
      return device
    },
    async receipt(url, input) {
      const checked = await request(url, 'receipt', { commandId: input.commandId, input })
      if (checked.status === 'committed') {
        assert.equal(checked.actor, actor)
        assert.equal(checked.terminal, 'POS-' + device)
      }
      return checked
    },
  }
}

const command = (kind, data) => ({ commandId: randomUUID(), kind, ...data })
const sessions = (state) =>
  state.dining.sessions.map(({ sessionId, version }) => ({ sessionId, version }))

async function dinner() {
  mkdirSync(root, { recursive: true })
  const run = basename(mkdtempSync(join(root, 'm5-dinner-')))
  const owner = terminal('0582', 'owner')
  const cashier = terminal('9083', 'cashier')
  let close, cash, paid, sent, tasks
  let work, jobs
  await host(run, 'before', async (url) => {
    await owner.identity(url, 'setup', { name: 'Demo Pine', newPin: '0582', confirm: '0582' })
    const main = await owner.login(url)
    await owner.identity(url, 'create', {
      name: 'Demo Chen',
      role: 'cashier',
      newPin: '9083',
      confirm: '9083',
      adminPin: '0582',
      temporary: false,
      reason: 'dinner rehearsal',
    })
    const { pairCode } = await owner.identity(url, 'issuePair', { name: 'Counter' })
    await cashier.identity(url, 'pair', { code: pairCode })
    assert.notEqual(await cashier.login(url), main)
    const dayId = (await owner.submit(url, command('openDay'))).entityId
    const orderId = (await owner.submit(url, command('seat', { dayId, tableId: 'A03', guests: 2 })))
      .entityId
    const ref = { dayId, orderId }
    const add = async (version, rice) =>
      (
        await owner.submit(
          url,
          command('add', { ...ref, version, code: 'C12', revision: 1, choices: ['egg', rice] }),
        )
      ).portionId
    const portionIds = [await add(1, 'white'), await add(2, 'fried')]
    sent = command('send', { ...ref, version: 3, portionIds })
    const { checkId } = await owner.submit(url, sent)
    const counter = await cashier.state(url)
    assert.equal(counter.orders[0].check.due, 2740)
    cash = command('cash', { ...ref, version: 4, checkId, tendered: 3000, requireReceipt: true })
    paid = await cashier.submit(url, cash)
    assert.equal(paid.change, 260)
    await cashier.submit(url, command('confirmCash', { dayId, paymentId: paid.paymentId }))
    const ready = await owner.state(url)
    tasks = ready.tasks
    assert.deepEqual(tasks.map((t) => t.portionId).sort(), [...portionIds].sort())
    assert.ok(tasks.every((t) => t.commandId === sent.commandId))
    work = (await owner.kitchen(url, 'board')).items
    assert.deepEqual([...new Set(work.map((w) => w.portionId))].sort(), [...portionIds].sort())
    assert.ok(work.every((w) => w.progress === 'pending' && w.body.mode === 'display'))
    jobs = (await owner.kitchen(url, 'jobs')).jobs
    assert.deepEqual(
      jobs.map((j) => [j.kind, j.status]),
      [['receipt', 'manual']],
    )
    const clear = sessions(ready)
    assert.equal(clear.length, 1)
    close = command('closeDay', { dayId, revision: ready.closing.revision, clear })
    await assert.rejects(owner.submit(url, close), { name: 'TypeError' })
  })
  await host(run, 'after', async (url) => {
    await owner.login(url)
    assert.equal((await owner.receipt(url, close)).status, 'absent')
    const open = await owner.state(url)
    assert.equal(open.days.length, 1)
    assert.equal(open.days[0].report, null)
    assert.equal(open.days[0].closed, null)
    assert.deepEqual(sessions(open), close.clear)
    assert.equal(open.closing.revision, close.revision)
    assert.deepEqual(open.tasks, tasks)
    assert.deepEqual((await owner.kitchen(url, 'board')).items, work)
    assert.deepEqual((await owner.kitchen(url, 'jobs')).jobs, jobs)
    console.log('PASS L08 local before dispatch, no receipt, table and open batch intact')
    await assert.rejects(owner.submit(url, close), { name: 'TypeError' })
  })
  await host(run, 'verify', async (url) => {
    await owner.login(url)
    const checked = await owner.receipt(url, close)
    assert.equal(checked.status, 'committed')
    assert.equal(checked.result.entityId, close.dayId)
    assert.deepEqual(
      checked.result.cleared.map((t) => t.tableId),
      ['A03'],
    )
    await cashier.login(url)
    assert.deepEqual((await cashier.receipt(url, cash)).result, paid)
    const sealed = await owner.state(url)
    assert.equal(sealed.days.length, 1)
    const [day] = sealed.days
    assert.equal(day.id, close.dayId)
    assert.ok(day.closed)
    const r = day.report
    assert.deepEqual(
      [r.orders, r.tax, r.due, r.tendered, r.change, r.net],
      [1, 0, 2740, 3000, 260, 2740],
    )
    assert.deepEqual([r.metrics.guests, r.metrics.payments, r.metrics.checks], [2, 1, 1])
    assert.deepEqual(sessions(sealed), [])
    assert.deepEqual(sealed.tasks, tasks)
    assert.deepEqual((await owner.kitchen(url, 'jobs')).jobs, jobs)
    assert.deepEqual((await owner.kitchen(url, 'board')).items, [])
    console.log('PASS E06 component snapshots and one receipt survived Store Core restarts')
    for (const { commandId } of [sent, cash, close])
      assert.equal(
        sealed.audit.filter((a) => a.commandId === commandId && a.outcome === 'success').length,
        1,
      )
    assert.deepEqual(await owner.receipt(url, close), checked)
    assert.deepEqual(await owner.state(url), sealed)
    console.log(
      'PASS L06/L08 local after commit, two terminals, 2 tasks, 3000 - 260 = 2740, one sealed batch',
    )
  })
}

if (process.send) await serve()
else await dinner()
