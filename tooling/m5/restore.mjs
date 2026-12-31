import { previousMerchant } from '../testing/legacy.ts'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { createServer } from '../../apps/store-core/src/server.ts'
import { newRestoreLab, backupLab, restoreLab } from '../../apps/store-core/src/platform/restore.ts'

// All stores and people here are synthetic. Only the offline Store Core tool handles files.
const lab = newRestoreLab()
const owner = { pin: '0582' }
const cashier = { pin: '9083' }
let path = lab.original
const start = () => previousMerchant(createServer)({ dbPath: path, store: true, approvalMode: 'strict' })
let app = await start()
const request = async (client, route, payload, id) => {
  const headers = { 'x-store-version': '1', 'x-command-id': randomUUID() }
  // Pass the old secret under the replacement store's cookie name. A path change alone
  // must not explain why the old device is rejected.
  if (client.secret)
    headers.cookie =
      'dh_' + createHash('sha256').update(path).digest('hex').slice(0, 16) + '=' + client.secret
  if (client.token) headers.authorization = 'Bearer ' + client.token
  if (id) headers['x-approval-id'] = id
  const response = await app.inject({
    url: '/api/' + route,
    method: payload ? 'POST' : 'GET',
    headers,
    payload,
  })
  const data = response.json()
  if (response.cookies[0]) client.secret = response.cookies[0].value
  if (data.token) client.token = data.token
  return data
}
const success = (data) => {
  if (!data.ok) throw Error('Expected success, received ' + (data.error?.code ?? data.error))
  return data
}
const account = async (client, action, fields = {}) =>
  success(await request(client, 'identity', { v: 1, action, ...fields }))
const login = (client) => account(client, 'login', { pin: client.pin })
const state = (client) => request(client, 'state')
const submit = async (input, id, client = owner) =>
  success(await request(client, 'commands', input, id)).result
const approve = async (input) => {
  const { id } = success(
    await request(owner, 'approval', {
      action: 'begin',
      route: 'command',
      input,
      scopes: ['manager', 'restock'],
    }),
  )
  success(await request(owner, 'approval', { action: 'verify', id, pin: owner.pin }))
  return id
}
const pair = async (manager, client, name) => {
  const { pairCode } = await account(manager, 'issuePair', { name })
  await account(client, 'pair', { code: pairCode })
}
try {
  const { recoveryCode } = await account(owner, 'setup', {
    name: 'Demo Pine',
    newPin: owner.pin,
    confirm: owner.pin,
  })
  await login(owner)
  await account(owner, 'create', {
    adminPin: owner.pin,
    role: 'cashier',
    name: 'Demo Chen',
    newPin: cashier.pin,
    confirm: cashier.pin,
    temporary: false,
    reason: 'training',
  })
  await pair(owner, cashier, 'Counter')
  const counter = (await account(owner, 'status')).devices.find((d) => d.name === 'Counter')
  await account(owner, 'setIdle', {
    deviceId: counter.id,
    adminPin: owner.pin,
    seconds: 120,
    reason: 'training',
  })
  await login(cashier)
  const dayId = (await submit({ kind: 'openDay', commandId: 'open' })).entityId
  const orderId = (await submit({ kind: 'seat', commandId: 'seat', guests: 2, tableId: 'A03', dayId }))
    .entityId
  const ref = { dayId, orderId }
  const ids = []
  for (const choices of [
    ['egg', 'white'],
    ['hot', 'fried'],
    ['egg', 'white'],
  ]) {
    const index = ids.length + 1
    ids.push(
      (
        await submit({
          ...ref,
          kind: 'add',
          commandId: 'add' + index,
          version: index,
          code: 'C12',
          revision: 1,
          choices,
        })
      ).portionId,
    )
  }
  const { checkId } = await submit({
    ...ref,
    kind: 'send',
    commandId: 'sent',
    version: 4,
    portionIds: ids,
  })
  const cancel = {
    ...ref,
    kind: 'cancelPortion',
    version: 5,
    commandId: 'cancel',
    portionId: ids[2],
    reason: 'cancel',
    restock: { unprepared: true, reason: 'unused' },
  }
  const stale = await approve(cancel)
  // D07: drop before submission, rebuild process-local approvals and check the order first.
  await app.close()
  app = await start()
  await login(owner)
  const unsent = await state(owner)
  assert.equal(success(await request(owner, 'receipt', { commandId: 'cancel' })).status, 'absent')
  assert.equal(unsent.orders[0].check.due, 4035)
  assert.equal(
    unsent.audit.some((a) => a.commandId === 'cancel'),
    false,
  )
  assert.equal((await request(owner, 'commands', cancel, stale)).ok, false)
  const receipt = await submit(cancel, await approve(cancel))
  console.log('PASS D07: interrupted before write, fresh approval and manual same-ID retry')
  await app.close()
  app = await start()
  await login(owner)
  assert.deepEqual(await submit(cancel), receipt)
  assert.equal(
    (await request(owner, 'commands', { ...cancel, reason: 'changed' })).error.code,
    'COMMAND_MISMATCH',
  )
  const snapshot = await state(owner)
  assert.equal(snapshot.orders[0].check.due, 2740)
  assert.equal(snapshot.tasks.length, 3)
  assert.equal(snapshot.stock.find((row) => row.code === 'C12').remaining, 18)
  assert.equal(
    snapshot.audit.filter((a) => a.commandId === 'cancel' && a.outcome === 'success').length,
    1,
  )
  const { pairCode } = await account(owner, 'issuePair', { name: 'Unused' })
  const before = await account(owner, 'status')
  console.log('PASS D05: approved command replayed once after restart, changed input rejected')
  await app.close()
  const cutoff = await backupLab(lab)
  app = await start()
  await login(cashier)
  const cash = {
    ...ref,
    commandId: 'cash',
    kind: 'cash',
    version: 6,
    tendered: 3000,
    checkId,
    requireReceipt: true,
  }
  const paid = await submit(cash, undefined, cashier)
  assert.equal(paid.change, 260)
  const oldSession = { ...cashier }
  await account(cashier, 'logout')
  assert.equal((await state(oldSession)).ok, false)
  assert.equal((await request(oldSession, 'receipt', { commandId: 'cash' })).ok, false)
  const checked = success(await request(owner, 'receipt', { commandId: 'cash' }))
  assert.equal(checked.status, 'committed')
  assert.deepEqual(checked.result, paid)
  assert.equal((await request(owner, 'commands', cash)).error.code, 'COMMAND_MISMATCH')
  const pending = (await state(owner)).closing.pending
  assert.equal(pending.length, 1)
  assert.equal(pending[0].paymentId, paid.paymentId)
  await submit({ kind: 'confirmCash', dayId, paymentId: paid.paymentId, commandId: 'confirm' })
  assert.equal((await state(owner)).closing.pending.length, 0)
  await login(cashier)
  console.log('PASS D06: invalid session refused, other operator verified a single pending cash receipt')
  await app.close()
  const restored = await restoreLab(lab)
  assert.deepEqual(restored.cutoff, cutoff)
  assert.equal(restored.missingPayments, 1)
  assert.equal(restored.missingCents, 2740)
  path = restored.path
  app = await start()
  for (const client of [owner, cashier]) {
    assert.equal((await state(client)).ok, false)
    assert.equal(
      (await request(client, 'identity', { v: 1, action: 'login', pin: client.pin })).error,
      'UNPAIRED',
    )
  }
  assert.equal((await request({}, 'identity', { v: 1, action: 'pair', code: pairCode })).ok, false)
  const recovered = { pin: '6581' }
  await account(recovered, 'recover', {
    code: recoveryCode,
    newPin: recovered.pin,
    confirm: recovered.pin,
  })
  await login(recovered)
  const directory = await account(recovered, 'status')
  assert.equal(directory.devices.filter((d) => d.status === 'revoked').length, 2)
  assert.equal(directory.devices.find((d) => d.id === counter.id).idleSeconds, 120)
  for (const { id, name, policy, idleSeconds } of before.devices) {
    const restoredDevice = directory.devices.find((d) => d.id === id)
    assert.equal(restoredDevice.name, name)
    assert.equal(restoredDevice.idleSeconds, idleSeconds)
    assert.deepEqual(restoredDevice.policy, policy)
  }
  for (const { id, name, role } of before.employees) {
    const employee = directory.employees.find((e) => e.id === id)
    assert.equal(employee.name, name)
    assert.equal(employee.role, role)
  }
  const restoredState = await state(recovered)
  for (const section of [
    'catalog',
    'menu',
    'tables',
    'store',
    'settings',
    'orders',
    'settlements',
    'audit',
  ])
    assert.deepEqual(restoredState[section], snapshot[section])
  const client = { pin: cashier.pin }
  await pair(recovered, client, 'New counter')
  await login(client)
  const after = await state(client)
  assert.equal(after.orders[0].id, orderId)
  assert.equal(after.orders[0].check.due, 2740)
  assert.equal(after.orders[0].payment, null)
  assert.equal(after.tasks.length, 3)
  console.log(
    'PASS L09 simulation: original stopped, all prior devices invalid, local recovery and new pairing OK',
  )
  console.log(
    'Reconcile manually. Backup cutoff',
    cutoff,
    'through last audited activity',
    restored.stoppedAt,
    'missing cash receipts',
    restored.missingPayments,
    'missing cents',
    restored.missingCents,
  )
} finally {
  await app.close()
}
