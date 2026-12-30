import { expect, it, beforeEach, afterEach } from 'vitest'
import { mkdirSync, mkdtempSync, renameSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { createServer } from '../src/server.ts'
import { initialize } from '../src/platform/database.ts'
import { prepareSessionLookup } from '../src/modules/sessions/index.ts'
import type { IdentityResult } from '@dinehalo/contracts'

let app: Awaited<ReturnType<typeof createServer>>, dbPath: string
const primary = { cookie: '', token: '' }
const secondary = { cookie: '', token: '' }
async function start() {
  app = await createServer({ dbPath, identityOnly: true })
}
beforeEach(async () => {
  const root = fileURLToPath(new URL('../../../.local/test/', import.meta.url))
  mkdirSync(root, { recursive: true })
  dbPath = mkdtempSync(root + 'm51-') + '/store.sqlite'
  primary.cookie = primary.token = secondary.cookie = secondary.token = ''
  await start()
})
afterEach(async () => {
  await app.close()
})
async function call(
  action: string,
  fields: object = {},
  client = primary,
  commandId: string = crypto.randomUUID(),
) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/identity',
    headers: {
      cookie: client.cookie,
      authorization: 'Bearer ' + client.token,
      'x-command-id': commandId,
    },
    payload: { v: 1, action, ...fields },
  })
  const data = res.json<IdentityResult>()
  if (data.ok) {
    if (res.cookies[0]) client.cookie = res.cookies[0].name + '=' + res.cookies[0].value
    if (data.token) client.token = data.token
  }
  return data
}
const pin = '0743'
const newPin = (newPin: string) => ({ newPin, confirm: newPin })
const owner = { name: 'Pine', ...newPin(pin) }
const admin = { reason: 'training', adminPin: pin }
const valid = (value: IdentityResult) => {
  if (!value.ok) throw Error(value.error)
  return value
}
async function setup() {
  const result = valid(await call('setup', owner))
  valid(await call('login', { pin }))
  return result
}
it('D03 upgrades an existing device without re-pairing and refreshes the HTTP cookie only once', async () => {
  await setup()
  await app.close()
  const db = new Database(dbPath)
  const seen = Date.now() - 2 * 86400000
  try {
    db.prepare(
      `UPDATE identity_devices SET limits=json_set(json_remove(limits,'$.renewedOn','$.pairingExpiresAt','$.lastActive'),'$.lastSeen',?)`,
    ).run(seen)
  } finally {
    db.close()
  }
  await start()
  const post = (payload: object) =>
    app.inject({
      method: 'POST',
      url: '/api/identity',
      headers: { cookie: primary.cookie },
      payload: { v: 1, ...payload },
    })
  const status = await post({ action: 'status' })
  expect(status.json()).toMatchObject({ paired: true })
  expect(status.cookies).toHaveLength(0)
  const inspect = new Database(dbPath, { readonly: true })
  try {
    const row = inspect
      .prepare("SELECT json_extract(limits,'$.pairingExpiresAt') AS deadline FROM identity_devices")
      .get()
    expect(row).toEqual({ deadline: seen + 365 * 86400000 })
  } finally {
    inspect.close()
  }
  const success = await post({ action: 'login', pin })
  expect(success.cookies).toHaveLength(1)
  const renewed = success.cookies[0]!
  expect(renewed.name + '=' + renewed.value === primary.cookie).toBe(true)
  expect(renewed).toMatchObject({
    maxAge: 31536000,
    httpOnly: true,
    path: '/api/identity',
    sameSite: 'Strict',
  })
  expect(success.body.includes(renewed.value)).toBe(false)
  await app.close()
  await start()
  expect((await post({ action: 'login', pin })).cookies).toHaveLength(0)
})
it('D02 cancellation, race and D03 revocation invalidate previous credentials without exposing secrets', async () => {
  await setup()
  const issue = () => call('issuePair', { name: 'B' })
  const cancelled = valid(await issue()).pairCode
  expect(valid(await call('status')).pendingPair).toBe(true)
  valid(await call('cancelPair'))
  expect(valid(await call('status')).pendingPair).toBe(false)
  expect(await call('pair', { code: cancelled }, secondary)).toMatchObject({ error: 'FORBIDDEN' })
  const code = valid(await issue()).pairCode
  const clients = [secondary, { token: '', cookie: '' }]
  const replies = await Promise.all(clients.map((client) => call('pair', { code }, client)))
  expect(replies.filter((r) => r.ok)).toHaveLength(1)
  const paired = clients.find((c) => c.cookie)!
  valid(
    await call('create', { ...admin, name: 'B', role: 'server', temporary: false, ...newPin('8406') }),
  )
  const session = valid(await call('login', { pin: '8406' }, paired)).session!
  const deviceId = session.deviceId
  expect(await call('revokeDevice', { ...admin, deviceId }, paired)).toMatchObject({
    error: 'FORBIDDEN',
  })
  valid(await call('revokeDevice', { ...admin, deviceId }))
  expect(await call('status', {}, paired)).toMatchObject({ error: 'UNPAIRED' })
  expect(await call('login', { pin: '8406' }, paired)).toMatchObject({ error: 'UNPAIRED' })
  const directory = valid(await call('status')).devices!
  expect(directory).toContainEqual(
    expect.objectContaining({
      id: deviceId,
      status: 'revoked',
      station: 'secondary',
      lastSeen: expect.any(Number),
    }),
  )
  expect(JSON.stringify(directory)).not.toContain(paired.cookie.split('=')[1]!)
  const reissue = valid(await issue())
  valid(await call('pair', { code: reissue.pairCode }, paired))
  expect(valid(await call('login', { pin: '8406' }, paired)).session?.deviceId).not.toBe(deviceId)
})

it('D02 D03 expires codes at five minutes and rolls back interrupted revocation', async () => {
  await setup()
  const sql = new Database(dbPath)
  try {
    const issued = valid(await call('issuePair', { name: 'Counter' }))
    const lifetime = sql
      .prepare(
        "SELECT expires - (SELECT max(at) FROM identity_audit WHERE action='issuePair') FROM identity_pairs",
      )
      .pluck()
      .get()
    expect(lifetime).toBe(300000)
    sql.prepare('UPDATE identity_pairs SET expires=?').run(Date.now())
    expect(await call('pair', { code: issued.pairCode }, secondary)).toMatchObject({
      error: 'FORBIDDEN',
    })
    const active = valid(await call('issuePair', { name: 'Counter' }))
    valid(await call('pair', { code: active.pairCode }, secondary))
    valid(
      await call('create', {
        ...admin,
        ...newPin('8406'),
        name: 'Jun',
        role: 'manager',
        temporary: false,
      }),
    )
    const deviceId = valid(await call('login', { pin: '8406' }, secondary)).session!.deviceId
    const pending = valid(await call('issuePair', { name: 'Unclaimed' }, secondary))
    sql.exec(
      "CREATE TRIGGER reject_revoke BEFORE INSERT ON identity_audit WHEN NEW.action='revokeDevice' AND NEW.success=1 BEGIN SELECT RAISE(ABORT,'fault'); END",
    )
    expect(await call('revokeDevice', { ...admin, deviceId })).toMatchObject({ error: 'UNAVAILABLE' })
    expect(valid(await call('status', {}, secondary)).pendingPair).toBe(true)
    sql.exec('DROP TRIGGER reject_revoke')
    const commandId = crypto.randomUUID()
    const revoke = () => call('revokeDevice', { ...admin, deviceId }, primary, commandId)
    valid(await revoke())
    valid(await revoke())
    expect(
      sql
        .prepare("SELECT count(*) FROM identity_audit WHERE action='revokeDevice' AND success=1")
        .pluck()
        .get(),
    ).toBe(1)
    expect(await call('pair', { code: pending.pairCode }, { cookie: '', token: '' })).toMatchObject({
      error: 'FORBIDDEN',
    })
  } finally {
    sql.close()
  }
})

it('D04 device policy is scoped, persistent and does not change login authority', async () => {
  await setup()
  const me = valid(await call('status')).session!
  const policy = { home: 'floor', mode: 'complete', events: ['send', 'pickup'], allowContinue: false }
  const fields = { ...admin, deviceId: me.deviceId, policy, seconds: 60, name: 'Counter' }
  expect(
    await call('setDevice', { ...fields, policy: { ...policy, events: ['invalid'] } }),
  ).toMatchObject({ error: 'INVALID' })
  const id = crypto.randomUUID()
  valid(await call('setDevice', fields, primary, id))
  await app.close()
  await start()
  valid(
    await call(
      'setDevice',
      {
        ...fields,
        policy: { mode: policy.mode, home: policy.home, events: policy.events, allowContinue: false },
      },
      primary,
      id,
    ),
  )
  expect(
    await call('setDevice', { ...fields, policy: { ...policy, events: ['send'] } }, primary, id),
  ).toMatchObject({ error: 'CONFLICT' })
  const state = valid(await call('status'))
  expect(state.session).toMatchObject({ policy, idleSeconds: 60, role: 'owner' })
  expect(state.devices).toContainEqual(
    expect.objectContaining({ name: 'Counter', station: 'main', status: 'paired', policy }),
  )
  expect(await call('revokeDevice', { ...admin, deviceId: me.deviceId })).toMatchObject({
    error: 'INVALID',
  })
})
it('I04 I06 transactional lookup rejects temporary access, mismatched devices, exact expiry and revocation', async () => {
  await setup()
  const db = await initialize(dbPath, true)
  try {
    const lookup = await prepareSessionLookup(db, dbPath)
    const check = (client = primary, now = Date.now()) =>
      db
        .transaction()
        .execute((tx) =>
          lookup(tx, client.cookie.slice(client.cookie.indexOf('=') + 1), client.token, now),
        )
    const { expiresAt } = valid(await call('status')).session!
    expect((await check(primary, expiresAt - 1))?.actor.role).toBe('owner')
    expect(await check(primary, expiresAt)).toBeUndefined()
    valid(
      await call('create', {
        ...admin,
        name: 'Pine',
        role: 'cashier',
        ...newPin('0357'),
        temporary: true,
      }),
    )
    const { pairCode } = valid(await call('issuePair', { name: 'B' }))
    valid(await call('pair', { code: pairCode }, secondary))
    const employeeId = valid(await call('login', { pin: '0357' }, secondary)).session!.employeeId
    expect(await check(secondary)).toBeUndefined()
    expect(await check({ cookie: secondary.cookie, token: primary.token })).toBeUndefined()
    valid(await call('changePin', { pin: '0357', ...newPin('9627') }, secondary))
    valid(await call('login', { pin: '9627' }, secondary))
    expect((await check(secondary))?.actor.id).toBe(employeeId)
    valid(await call('forceLogout', { ...admin, employeeId }))
    expect(await check(secondary)).toBeUndefined()
    expect((await check())?.actor.role).toBe('owner')
  } finally {
    await db.destroy()
  }
})
it('I01 D01: only one local bootstrap, no legacy API or caller identity', async () => {
  expect(await call('status')).toMatchObject({ ok: true, initialized: false })
  expect((await app.inject('/api/state')).statusCode).toBe(403)
  for (const headers of [{ origin: 'https://not-local.invalid' }, { host: 'invalid.example' }]) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/identity',
      headers,
      payload: { v: 1, action: 'setup', ...owner },
    })
    expect(res.statusCode).toBe(403)
  }
  expect(await call('setup', { ...owner, v: 0 })).toEqual({ ok: false, error: 'UPGRADE_REQUIRED' })
  expect(await call('setup', { ...owner, approvedBy: 'Demo Chen' })).toEqual({
    ok: false,
    error: 'INVALID',
  })
  const results = await Promise.all([call('setup', owner), call('setup', owner)])
  expect(results.filter((x) => x.ok)).toHaveLength(1)
  expect(results.find((x) => !x.ok)).toMatchObject({ error: 'CONFLICT' })
  expect(await call('login', { pin }, secondary)).toMatchObject({ error: 'UNPAIRED' })
})
it('I03 recovers once offline, rejects old codes and sessions, fails closed without the key', async () => {
  const { recoveryCode } = await setup()
  const result = valid(await call('recover', { code: recoveryCode, ...newPin('5603') }))
  expect(result.recoveryCode).not.toEqual(recoveryCode)
  expect(await call('status')).toMatchObject({ error: 'UNAUTHENTICATED' })
  expect(await call('recover', { code: recoveryCode, ...newPin('8352') })).toMatchObject({ ok: false })
  expect(await call('login', { pin })).toMatchObject({ ok: false })
  valid(await call('login', { pin: '5603' }))
  await app.close()
  await expect(createServer({ dbPath })).rejects.toThrow()
  renameSync(dbPath + '.identity-key', dbPath + '.backup')
  await expect(start()).rejects.toThrow()
  renameSync(dbPath + '.backup', dbPath + '.identity-key')
  await start()
  expect(await call('setup', owner)).toMatchObject({ error: 'CONFLICT' })
})
it('I04 I06 D02 persists limits across restart and invalidates the previous terminal', async () => {
  await setup()
  const { pairCode } = valid(await call('issuePair', { name: 'B' }))
  valid(await call('pair', { code: pairCode }, secondary))
  expect(await call('pair', { code: pairCode }, { cookie: '', token: '' })).toMatchObject({ ok: false })
  for (let n = 0; n < 5; n++) await call('login', { pin: '5284' }, secondary)
  await app.close()
  await start()
  expect(await call('login', { pin }, secondary)).toMatchObject({ error: 'BLOCKED' })
  valid(await call('login', { pin }))
  const device = valid(await call('status')).devices?.find((d) => d.name === 'B')
  valid(await call('unblock', { ...admin, deviceId: device?.id }))
  valid(await call('login', { pin }, secondary))
  expect(await call('status')).toMatchObject({ error: 'UNAUTHENTICATED' })
  expect(await call('status', {}, secondary)).toMatchObject({ session: { role: 'owner' } })
  valid(await call('logout', {}, secondary))
  expect(await call('status', {}, secondary)).toMatchObject({ error: 'UNAUTHENTICATED' })
})
it('I02 I07: temporary access, role changes, disable, reset and redacted history', async () => {
  await setup()
  valid(
    await call('create', { ...admin, name: 'Lee', role: 'server', ...newPin('2186'), temporary: true }),
  )
  const employeeId = valid(await call('status')).employees?.find((e) => e.name === 'Lee')?.id
  const { pairCode } = valid(await call('issuePair', { name: 'B' }))
  valid(await call('pair', { code: pairCode }, secondary))
  expect(await call('login', { pin: '2186' }, secondary)).toMatchObject({ temporary: true })
  expect(await call('issuePair', { name: 'blocked' }, secondary)).toMatchObject({ error: 'FORBIDDEN' })
  valid(await call('changePin', { pin: '2186', ...newPin('4819') }, secondary))
  expect(await call('status', {}, secondary)).toMatchObject({ error: 'UNAUTHENTICATED' })
  valid(await call('login', { pin: '4819' }, secondary))
  const staff = valid(await call('status', {}, secondary))
  expect(staff.employees).toBeUndefined()
  expect(staff.session?.draftId).toBeTruthy()
  valid(await call('disable', { ...admin, employeeId }))
  expect(await call('status', {}, secondary)).toMatchObject({ error: 'UNAUTHENTICATED' })
  expect(await call('login', { pin: '4819' }, secondary)).toMatchObject({ ok: false })
  valid(await call('reset', { ...admin, employeeId, ...newPin('4307'), temporary: false }))
  expect(valid(await call('login', { pin: '4307' }, secondary)).session?.draftId).not.toBe(
    staff.session?.draftId,
  )
  const db = new Database(dbPath, { readonly: true })
  try {
    const audit = db.prepare('select detail from identity_audit').all()
    expect(audit.length).toBeGreaterThan(5)
    expect(JSON.stringify(audit)).not.toMatch(/"(0743|4819|2186|4307)"/)
  } finally {
    db.close()
  }
})

it('I05 I06 changing an idle policy cannot extend a session or clear a PIN lockout', async () => {
  await setup()
  const session = valid(await call('status')).session!
  expect(session.idleSeconds).toBe(300)
  const deviceId = session.deviceId
  const policy = { ...admin, deviceId, seconds: 30 }
  for (let n = 0; n < 5; n++) await call('login', { pin: '8926' })
  valid(await call('setIdle', policy))
  const current = valid(await call('status')).session!
  expect(current.idleSeconds).toBe(30)
  expect(current.expiresAt).toBe(session.expiresAt - 270000)
  valid(await call('setIdle', { ...policy, seconds: 600 }))
  expect(valid(await call('status')).session?.expiresAt).toBe(current.expiresAt)
  valid(await call('setIdle', { ...policy, seconds: 120 }))
  expect(valid(await call('status')).session?.expiresAt).toBe(current.expiresAt)
  expect(valid(await call('touch')).session!.expiresAt).toBeGreaterThan(current.expiresAt)
  expect(await call('login', { pin })).toMatchObject({ error: 'BLOCKED' })
  const pair = valid(await call('issuePair', { name: 'B' }))
  valid(await call('logoutAll'))
  expect(await call('pair', { code: pair.pairCode }, secondary)).toMatchObject({ error: 'FORBIDDEN' })
  expect(await call('status')).toMatchObject({ error: 'UNAUTHENTICATED' })
})

it('I02: retries the same staff command once, rejects changed parameters, rolls back a broken audit', async () => {
  await setup()
  const fields = { ...admin, name: 'Ling', role: 'server', temporary: false, ...newPin('3917') }
  const id = crypto.randomUUID()
  const original = valid(await call('create', fields, primary, id))
  await app.close()
  await start()
  expect(await call('create', fields, primary, id)).toEqual(original)
  expect(await call('create', { ...fields, name: 'Wang' }, primary, id)).toMatchObject({
    error: 'CONFLICT',
  })
  const db = new Database(dbPath)
  try {
    expect(
      db
        .prepare("SELECT count(*) FROM identity_audit WHERE action='create' AND success=1")
        .pluck()
        .get(),
    ).toBe(1)
    db.exec(
      "CREATE TRIGGER fail_audit BEFORE INSERT ON identity_audit WHEN NEW.success=1 AND NEW.action='create' BEGIN SELECT RAISE(ABORT,'testing'); END",
    )
    expect(await call('create', { ...fields, ...newPin('9831') })).toMatchObject({
      error: 'UNAVAILABLE',
    })
    expect(db.prepare('SELECT count(*) FROM employees').pluck().get()).toBe(2)
  } finally {
    db.close()
  }
})
it('I04: distributed PIN failures alert managers and tighten further retries without locking other staff out', async () => {
  await setup()
  const { pairCode } = valid(await call('issuePair', { name: 'B' }))
  valid(await call('pair', { code: pairCode }, secondary))
  for (let i = 0; i < 5; i++) {
    await call('login', { pin: '8349' })
    await call('login', { pin: '8349' }, secondary)
  }
  expect(valid(await call('status')).securityAlert).toBe(true)
  const third = { cookie: '', token: '' }
  const next = valid(await call('issuePair', { name: 'C' }))
  valid(await call('pair', { code: next.pairCode }, third))
  expect(await call('login', { pin: '8349' }, third)).toMatchObject({
    error: 'BLOCKED',
    retryAfterMs: 30000,
  })
  valid(await call('touch'))
})

it('I05 I06: a session cannot travel between devices, survive demotion or renew on polling', async () => {
  await setup()
  valid(
    await call('create', {
      ...admin,
      ...newPin('0853'),
      name: 'Jun',
      role: 'manager',
      temporary: false,
    }),
  )
  const { pairCode } = valid(await call('issuePair', { name: 'B' }))
  valid(await call('pair', { code: pairCode }, secondary))
  const session = valid(await call('login', { pin: '0853' }, secondary)).session!
  expect(await call('status', {}, { cookie: primary.cookie, token: secondary.token })).toMatchObject({
    error: 'UNAUTHENTICATED',
  })
  const result = valid(await call('status', {}, secondary))
  expect(result.session?.expiresAt).toBe(session.expiresAt)
  const other = { ...admin, employeeId: session.employeeId, role: 'server', name: 'Jun' }
  valid(await call('update', other))
  expect(await call('status', {}, secondary)).toMatchObject({ error: 'UNAUTHENTICATED' })
  expect(valid(await call('login', { pin: '0853' }, secondary)).session?.role).toBe('server')
  expect(await call('issuePair', { name: 'invalid' }, secondary)).toMatchObject({ error: 'FORBIDDEN' })
  const sql = new Database(dbPath)
  try {
    sql.prepare('UPDATE identity_sessions SET expires=0 WHERE employee_id=?').run(session.employeeId)
  } finally {
    sql.close()
  }
  expect(await call('touch', {}, secondary)).toMatchObject({ error: 'UNAUTHENTICATED' })
  expect(valid(await call('status')).audit).toContainEqual(
    expect.objectContaining({
      action: 'update',
      device: expect.any(String),
      target: session.employeeId,
    }),
  )
})
it('D01 D02 foreign codes and cookies do not transfer between stores and site-data loss requires a fresh code', async () => {
  await setup()
  const code = valid(await call('issuePair', { name: 'Counter' })).pairCode!
  expect(code).toMatch(/^\d{6}$/)
  const other = await createServer({ dbPath: dbPath + '.other', identityOnly: true })
  try {
    const otherCall = (action: string, fields: object = {}, cookie = '', token = '') =>
      other.inject({
        method: 'POST',
        url: '/api/identity',
        payload: { v: 1, action, ...fields },
        headers: { cookie, authorization: 'Bearer ' + token },
      })
    const otherSetup = await otherCall('setup', owner)
    expect(otherSetup.json().ok).toBe(true)
    const foreign = otherSetup.cookies[0]!.name + '=' + primary.cookie.split('=')[1]
    expect((await otherCall('pair', { code })).json()).toMatchObject({ error: 'FORBIDDEN' })
    expect((await otherCall('login', { pin }, foreign)).json()).toMatchObject({ error: 'UNPAIRED' })
    expect((await otherCall('status', {}, foreign, primary.token)).json()).toMatchObject({
      error: 'UNPAIRED',
    })
  } finally {
    await other.close()
  }
  valid(await call('pair', { code }, secondary))
  const cleared = { cookie: '', token: '' }
  expect(await call('login', { pin }, cleared)).toMatchObject({ error: 'UNPAIRED' })
  expect(await call('pair', { code }, cleared)).toMatchObject({ error: 'FORBIDDEN' })
  const next = valid(await call('issuePair', { name: 'New counter' }))
  valid(await call('pair', { code: next.pairCode }, cleared))
  expect(cleared.cookie === secondary.cookie).toBe(false)
})

it('I06 D01 concurrent terminals elect one valid session even when the displaced client misses notifications', async () => {
  await setup()
  const code = valid(await call('issuePair', { name: 'Counter' })).pairCode
  valid(await call('pair', { code }, secondary))
  const offline = { ...primary }
  const clients = [primary, secondary]
  const results = await Promise.all(clients.map((client) => call('login', { pin }, client)))
  expect(results.filter((r) => r.ok)).toHaveLength(2)
  const active = await Promise.all(clients.map((client) => call('status', {}, client)))
  expect(active.filter((r) => r.ok)).toHaveLength(1)
  const current = clients[active.findIndex((r) => r.ok)]!
  const displaced = clients[active.findIndex((r) => !r.ok)]!
  expect(await call('touch', {}, offline)).toMatchObject({ error: 'UNAUTHENTICATED' })
  await app.close()
  await start()
  expect(await call('touch', {}, displaced)).toMatchObject({ error: 'UNAUTHENTICATED' })
  const pending = valid(await call('issuePair', { name: 'Unissued' }, current)).pairCode
  valid(await call('logoutAll', {}, current))
  for (const client of clients) {
    expect(await call('issuePair', { name: 'Lost' }, client)).toMatchObject({ error: 'UNAUTHENTICATED' })
    expect(valid(await call('status', {}, { ...client, token: '' })).paired).toBe(true)
  }
  expect(await call('pair', { code: pending }, { cookie: '', token: '' })).toMatchObject({
    error: 'FORBIDDEN',
  })
})

it('I02 I03 D02 manager cannot replace owner and concurrent recovery rotates exactly once, retaining manager sessions and devices', async () => {
  const setupResult = await setup()
  const ownerId = valid(await call('status')).session!.employeeId
  const managerPin = '8641'
  valid(
    await call('create', {
      ...admin,
      role: 'manager',
      name: 'Lin',
      temporary: false,
      ...newPin(managerPin),
    }),
  )
  const code = valid(await call('issuePair', { name: 'Counter' })).pairCode
  valid(await call('pair', { code }, secondary))
  valid(await call('login', { pin: managerPin }, secondary))
  const before = valid(await call('status', {}, secondary))
  expect(
    await call(
      'reset',
      { ...admin, adminPin: managerPin, employeeId: ownerId, ...newPin('6072'), temporary: false },
      secondary,
    ),
  ).toMatchObject({ error: 'FORBIDDEN' })
  const pending = valid(await call('issuePair', { name: 'Unused' })).pairCode
  const recover = { code: setupResult.recoveryCode, ...newPin('8063') }
  const replies = await Promise.all([call('recover', recover), call('recover', recover)])
  expect(replies.filter((r) => r.ok)).toHaveLength(1)
  expect(replies.filter((r) => !r.ok && r.error === 'FORBIDDEN')).toHaveLength(1)
  const next = valid(replies.find((r) => r.ok)!).recoveryCode!
  expect(!!next && next !== recover.code).toBe(true)
  expect(await call('touch')).toMatchObject({ error: 'UNAUTHENTICATED' })
  expect(await call('login', { pin })).toMatchObject({ error: 'PIN_INVALID' })
  expect(await call('pair', { code: pending }, { cookie: '', token: '' })).toMatchObject({
    error: 'FORBIDDEN',
  })
  const after = valid(await call('status', {}, secondary))
  expect(after.session).toEqual(before.session)
  expect(after.devices!.map((d) => d.id).sort()).toEqual(before.devices!.map((d) => d.id).sort())
  expect(after.employees!.map((e) => e.id).sort()).toEqual(before.employees!.map((e) => e.id).sort())
  expect(valid(await call('login', { pin: recover.newPin })).session?.employeeId).toBe(ownerId)
  const audit = JSON.stringify(valid(await call('status')).audit)
  for (const secret of [setupResult.recoveryCode!, next, primary.token, secondary.token])
    expect(audit.includes(secret)).toBe(false)
  const issued = valid(await call('issuePair', { name: 'Aux' }, secondary))
  const third = { cookie: '', token: '' }
  valid(await call('pair', { code: issued.pairCode }, third))
  const deviceId = valid(await call('status', {}, secondary)).devices!.find((d) => d.name === 'Aux')!.id
  valid(await call('revokeDevice', { ...admin, adminPin: managerPin, deviceId }, secondary))
  expect(await call('login', { pin: managerPin }, third)).toMatchObject({ error: 'UNPAIRED' })
})
it('D04 manager may configure all idle durations but a regular employee cannot imitate a manager or disable idle locking', async () => {
  await setup()
  for (const [role, newCode] of [
    ['manager', '8512'],
    ['server', '9206'],
  ] as const)
    valid(await call('create', { ...admin, name: role, role, temporary: false, ...newPin(newCode) }))
  const original = valid(await call('status')).session!
  const code = valid(await call('issuePair', { name: 'Counter' })).pairCode
  valid(await call('pair', { code }, secondary))
  const server = valid(await call('login', { pin: '9206' }, secondary)).session!
  const policy = { home: 'pickup', mode: 'idle', events: ['pickup'], allowContinue: false }
  const fields = {
    ...admin,
    adminPin: '8512',
    deviceId: server.deviceId,
    name: 'Counter',
    policy,
    seconds: 120,
  }
  expect(await call('issuePair', { name: 'More' }, secondary)).toMatchObject({ error: 'FORBIDDEN' })
  expect(await call('setDevice', fields, secondary)).toMatchObject({ error: 'FORBIDDEN' })
  expect(
    await call('setDevice', { ...fields, station: 'main', role: 'manager' }, secondary),
  ).toMatchObject({ error: 'INVALID' })
  const manager = valid(await call('login', { pin: '8512' })).session!
  for (const seconds of [0, 1, 1000])
    expect(await call('setDevice', { ...fields, seconds })).toMatchObject({ error: 'INVALID' })
  for (const seconds of [30, 60, 120, 300, 600, 900]) {
    valid(await call('setDevice', { ...fields, seconds }))
    const directory = valid(await call('status'))
    expect(directory.devices!.find((d) => d.id === server.deviceId)).toMatchObject({
      policy,
      idleSeconds: seconds,
      station: 'secondary',
    })
    expect(directory.session).toMatchObject({
      deviceId: manager.deviceId,
      policy: original.policy,
      idleSeconds: 300,
    })
  }
})
