import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, relative } from 'node:path'
import { clearTimeout, setTimeout } from 'node:timers'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const parent = join(root, '.local', 'test')
const serverUrl = new URL('../apps/store-core/dist/server.js', import.meta.url)
const keySuffix = '.contact-key'

// Only the child imports the compiled Store Core. The hook parks the response
// after the real command transaction commits, before any bytes reach the client.
async function serve() {
  const { createServer } = await import(serverUrl)
  const [{ run, phase, interrupt }] = await once(process, 'message')
  assert.match(run, /^m4-recovery-[a-zA-Z0-9]+$/)
  assert.ok(['original', 'missing-key', 'restored'].includes(phase))
  const app = await createServer({ dbPath: join(parent, run, phase, 'store.sqlite') })
  app.addHook('onSend', async (request, reply, payload) => {
    if (interrupt && request.body?.commandId === interrupt && reply.statusCode === 200) {
      process.send({ committed: interrupt })
      await new Promise(() => {})
    }
    return payload
  })
  const url = await app.listen({ host: '127.0.0.1', port: 0 })
  process.once('disconnect', async () => {
    await app.close()
  })
  process.send({ url })
}

async function usingCore(run, phase, interrupt, action) {
  const child = fork(new URL(import.meta.url), [], { windowsHide: true, execArgv: [] })
  const exited = once(child, 'exit')
  const timeout = setTimeout(() => child.kill('SIGKILL'), 30000)
  let killed = false
  try {
    const ready = once(child, 'message')
    child.send({ run, phase, interrupt })
    const [{ url }] = await Promise.race([
      ready,
      exited.then(() => {
        throw Error('Store Core stopped before listen')
      }),
    ])
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/)
    child.on('message', ({ committed }) => {
      if (interrupt && committed === interrupt) killed = child.kill('SIGKILL')
    })
    const state = async () => (await globalThis.fetch(url + '/api/state')).json()
    const post = async (command) => {
      const response = await globalThis.fetch(url + '/api/commands', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(command),
      })
      return response.json()
    }
    const ok = async (command) => {
      const value = await post(command)
      assert.equal(value.ok, true, command.kind + ' ' + value.error?.code)
      return value.result
    }
    const crash = async (command) => {
      assert.equal(command.commandId, interrupt)
      await assert.rejects(post(command), { name: 'TypeError' })
      await exited
      assert.ok(killed, 'expected a forced exit after commit')
    }
    return await action({ state, ok, post, crash })
  } finally {
    if (child.connected) child.disconnect()
    const [code] = await exited
    clearTimeout(timeout)
    if (!killed) assert.equal(code, 0)
  }
}

function command(kind, data = {}) {
  return { kind, terminal: 'POS-01', commandId: randomUUID(), ...data }
}
async function snapshot(source, target) {
  const Database = createRequire(serverUrl)('better-sqlite3')
  const db = new Database(source, { readonly: true, fileMustExist: true })
  try {
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok')
    assert.deepEqual(db.pragma('foreign_key_check'), [])
    assert.equal(db.prepare('SELECT max(name) FROM kysely_migration').pluck().get(), '017_settlements')
    if (target) await db.backup(target)
  } finally {
    db.close()
  }
}
async function drill() {
  mkdirSync(parent, { recursive: true })
  const work = mkdtempSync(join(parent, 'm4-recovery-'))
  const run = relative(parent, work)
  const original = join(work, 'original', 'store.sqlite')
  const missing = join(work, 'missing-key', 'store.sqlite')
  const restored = join(work, 'restored', 'store.sqlite')
  const backup = join(work, 'backup', 'copy.sqlite')
  const key = join(work, 'keys', 'copy.contact-key')
  for (const name of ['backup', 'keys', 'missing-key', 'restored']) mkdirSync(join(work, name))
  console.log('Synthetic run', relative(root, work))

  const interrupt = randomUUID()
  const first = await usingCore(run, 'original', interrupt, async ({ ok, state, crash }) => {
    const dayId = (await ok(command('openDay'))).entityId
    const orderId = (await ok(command('seat', { dayId, tableId: 'A03', guests: 3 }))).entityId
    const ref = { dayId, orderId }
    const add = async (version, rice) =>
      (await ok(command('add', { ...ref, version, code: 'C12', revision: 1, choices: ['egg', rice] })))
        .portionId
    const portionIds = [await add(1, 'white'), await add(2, 'fried')]
    await ok(command('send', { ...ref, version: 3, portionIds }))
    await ok(
      command('saveSplit', {
        dayId,
        targets: [{ orderId, version: 4 }],
        confirm: true,
        bills: [0, 1, 2].map(() => ({ portionIds: [] })),
        rules: [{ method: 'equal', portionIds, targets: [0, 1, 2].map((bill) => ({ bill })) }],
      }),
    )
    const initial = await state()
    const plan = initial.splits[0]
    assert.deepEqual(
      plan.bills.map((b) => b.total),
      [914, 913, 913],
    )
    const payment = command('payBills', {
      commandId: interrupt,
      dayId,
      planId: plan.id,
      quote: plan.quote,
      billIds: [plan.bills[0].id],
      tendered: 1000,
    })
    await crash(payment)
    return { payment, initial }
  })
  assert.ok(statSync(original + '-wal').size > 0)
  const { payment, initial } = first
  const { dayId } = payment
  const before = await usingCore(run, 'original', null, async ({ state, ok, post }) => {
    const recovered = await state()
    assert.deepEqual(recovered.tasks, initial.tasks)
    assert.deepEqual(recovered.stock, initial.stock)
    assert.equal(recovered.orders[0].check.due, 1826)
    assert.equal(recovered.settlements.length, 1)
    const receipt = await ok(payment)
    assert.equal(receipt.change, 86)
    assert.equal(receipt.paymentId, recovered.settlements[0].id)
    assert.deepEqual(await state(), recovered)
    const mismatch = await post({ ...payment, tendered: 1100 })
    assert.equal(mismatch.error?.code, 'COMMAND_MISMATCH')
    const current = await state()
    assert.equal(
      current.audit.filter((a) => a.commandId === interrupt && a.outcome === 'success').length,
      1,
    )
    return { current, receipt }
  })
  console.log('PASS forced exit, WAL restart, payment replay, mismatch refusal')
  await snapshot(original, backup)
  copyFileSync(original + keySuffix, key, constants.COPYFILE_EXCL)
  await snapshot(backup)
  copyFileSync(backup, missing, constants.COPYFILE_EXCL)
  await usingCore(run, 'missing-key', null, async ({ state }) => {
    const degraded = await state()
    assert.equal(degraded.capabilities.contacts, false)
    assert.deepEqual(degraded.settlements, before.current.settlements)
    assert.deepEqual(degraded.splits, before.current.splits)
  })
  assert.equal(existsSync(missing + keySuffix), false)
  console.log('PASS missing key detected, no replacement written, balances unchanged')
  copyFileSync(backup, restored, constants.COPYFILE_EXCL)
  copyFileSync(key, restored + keySuffix, constants.COPYFILE_EXCL)
  const closingId = randomUUID()
  const close = await usingCore(run, 'restored', closingId, async ({ ok, state, crash }) => {
    const restoredState = await state()
    assert.equal(restoredState.capabilities.contacts, true)
    assert.deepEqual(restoredState, before.current)
    assert.deepEqual(await ok(payment), before.receipt)
    const p = restoredState.splits[0]
    const cash = await ok(
      command('payBills', {
        dayId,
        planId: p.id,
        quote: p.quote,
        billIds: p.bills.map((b) => b.id),
        tendered: 2000,
      }),
    )
    assert.equal(cash.change, 174)
    const s = await state()
    assert.equal(s.settlements.length, 2)
    assert.deepEqual(s.tasks, initial.tasks)
    const clear = s.dining.sessions.map(({ sessionId, version }) => ({ sessionId, version }))
    const close = command('closeDay', {
      commandId: closingId,
      dayId,
      revision: s.closing.revision,
      clear,
    })
    console.log('PASS separate restore, integrity and foreign keys, exact state, second cash')
    await crash(close)
    return close
  })
  await usingCore(run, 'restored', null, async ({ state, ok }) => {
    const sealed = await state()
    const report = sealed.days[0].report
    assert.deepEqual([report.orders, report.tendered, report.change, report.net], [1, 3000, 260, 2740])
    assert.deepEqual([report.metrics.guests, report.metrics.payments, report.metrics.checks], [3, 2, 3])
    assert.equal(sealed.dining.sessions.length, 0)
    assert.equal(
      sealed.audit.filter((a) => a.commandId === closingId && a.outcome === 'success').length,
      1,
    )
    assert.equal((await ok(close)).entityId, dayId)
    assert.deepEqual(await ok(payment), before.receipt)
    assert.deepEqual(await state(), sealed)
  })
  await snapshot(restored)
  console.log(
    'PASS forced exit at closing, sealed replay, 3 guests / 3 bills / 2 payments / net 2740 cents',
  )
}

if (process.send) await serve()
else await drill()
