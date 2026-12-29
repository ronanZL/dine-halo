import { it, expect } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { renameSync, writeFileSync } from 'node:fs'
import { demoManager } from '@dinehalo/contracts'
import { localMinute } from '@dinehalo/domain-primitives'
import { app, file, base, open, ok, state, fail, sql, restart, send, close } from './harness.ts'
import { initialize } from '../src/platform/database.ts'
import { restoreQualityFixture } from './quality-fixture.ts'
const phone = '2125550138'
async function access(payload: object) {
  const r = await app.inject({
    method: 'POST',
    url: '/api/contact',
    payload: { terminal: 'POS-01', ...payload },
  })
  expect(r.headers['cache-control']).toBe('no-store')
  return r.json()
}
const seal = async (value = phone) => (await access({ action: 'seal', phone: value })).token as string
async function setup() {
  const zone = 'America/New_York'
  sql('UPDATE stores SET cutoff=' + ((Number(localMinute(new Date(), zone).slice(11, 13)) + 12) % 24))
  const dayId = (await ok(open())).entityId
  const reservation = {
    name: '小林',
    source: 'phone' as const,
    due: localMinute(new Date(Date.now() + 1200000), zone),
    token: await seal(),
  }
  return {
    ...base(),
    kind: 'quick' as const,
    mode: 'toGo' as const,
    code: 'D12',
    revision: 1,
    choices: [],
    dayId,
    reservation,
  }
}
it('C01 008 migration fails atomically and preserves tail-only records', async () => {
  const c = await setup()
  const a = await ok(c)
  restoreQualityFixture()
  sql(
    "DROP TABLE setting_logos; DROP TABLE day_context; DELETE FROM kysely_migration WHERE name='011_quality'; DROP TABLE settings; DELETE FROM kysely_migration WHERE name='010_settings'; DROP TABLE contacts; DROP TABLE contact_store; DELETE FROM kysely_migration WHERE name='009_contacts'; CREATE TRIGGER fault BEFORE INSERT ON kysely_migration WHEN NEW.name='009_contacts' BEGIN SELECT RAISE(ABORT,'test'); END",
  )
  await expect(initialize(file)).rejects.toThrow()
  sql('DROP TRIGGER fault')
  await restart()
  expect(await ok(c)).toEqual(a)
  expect((await state()).orders[0]?.collection).toMatchObject({ tail: '0138', contact: false })
})
it('C02-C06 encrypted booking, atomic rollback, exact match, access audit, edit and clear', async () => {
  const c = await setup()
  const { reservation: r, dayId } = c
  expect(await seal('0138')).toBeUndefined()
  await fail({ ...c, ...base(), reservation: { ...r, token: 'invalid' } }, 'CONTACT_INVALID')
  await fail(
    { ...c, ...base(), reservation: { source: 'phone', name: r.name, due: r.due } },
    'CONTACT_REQUIRED',
  )
  sql("CREATE TRIGGER fault BEFORE UPDATE ON commands BEGIN SELECT RAISE(ABORT,'test'); END")
  await fail(c, 'INTERNAL')
  sql('DROP TRIGGER fault')
  expect((await state()).orders).toHaveLength(0)
  const a = await ok(c)
  await restart()
  expect(await ok(c)).toEqual(a)
  const orderId = a.entityId
  const query = { action: 'view', orderId, version: 1 }
  expect((await access(query)).error).toBe('APPROVAL_REQUIRED')
  const auth = { ...query, approvedBy: demoManager }
  expect((await access(auth)).phone).toBe(phone)
  expect((await access({ ...auth, action: 'copy' })).phone).toBe(phone)
  sql("CREATE TRIGGER fault BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT,'test'); END")
  expect((await access(auth)).phone).toBeUndefined()
  sql('DROP TRIGGER fault')
  const b = await ok({ ...c, ...base(), reservation: { ...r, token: await seal('6465550138') } })
  expect((await access({ action: 'search', phone })).ids).toEqual([orderId])
  const s = await state()
  expect(s.orders.filter((o) => o.collection?.tail === '0138')).toHaveLength(2)
  expect(JSON.stringify(s)).not.toContain(phone)
  expect(JSON.stringify(s)).not.toContain(r.token)
  expect(s.audit.filter((x) => x.kind === 'contact')).toHaveLength(4)
  const db = new DatabaseSync(file)
  try {
    for (const table of ['contacts', 'commands', 'audit', 'pickups'])
      expect(JSON.stringify(db.prepare('select * from ' + table).all())).not.toContain(phone)
  } finally {
    db.close()
  }
  const change = { kind: 'changeMode' as const, mode: 'toGo' as const, orderId, dayId, version: 1 }
  await ok({ ...base(), ...change, reservation: { ...r, token: await seal('7185550199') } })
  expect((await access(auth)).error).toBe('VERSION_CONFLICT')
  expect((await access({ ...auth, version: 2 })).phone).toBe('7185550199')
  await ok({ ...base(), ...change, version: 2 })
  expect((await access({ ...auth, version: 3 })).phone).toBeUndefined()
  expect((await access({ action: 'search', phone: '6465550138' })).ids).toEqual([b.entityId])
})
it('C07 retention starts at handover, not payment', async () => {
  const c = await setup(),
    a = await ok(c)
  const ref = { dayId: c.dayId, orderId: a.entityId }
  const bill = await ok(send({ ...ref, version: 1 }, a.portionId!))
  await ok({ ...ref, ...base(), kind: 'cash', version: 2, checkId: bill.checkId!, tendered: 2000 })
  const view = { action: 'view', orderId: a.entityId, approvedBy: demoManager }
  // The plain-text contact audit must not break closing or enter the sealed sales report.
  expect((await access({ ...view, version: 3 })).phone).toBe(phone)
  await ok({ ...close(c.dayId), carry: [a.entityId] })
  await restart()
  expect(JSON.stringify((await state()).days[0]!.report)).not.toContain(phone)
  expect((await access({ ...view, version: 3 })).phone).toBe(phone)
  await ok({ ...ref, ...base(), kind: 'pickup', step: 'ready', version: 3 })
  await ok({ ...ref, ...base(), kind: 'pickup', step: 'collect', version: 4 })
  expect((await access({ ...view, version: 5 })).phone).toBe(phone)
  sql("UPDATE contacts SET ended='2000-01-01T00:00:00.000Z'")
  expect((await access({ ...view, version: 5 })).phone).toBeUndefined()
  expect((await state()).orders[0]?.collection?.tail).toBeNull()
  expect((await state()).days[0]?.report?.net).toBe(1495)
})
it('C08 wrong ciphertext or missing key never returns a phone', async () => {
  const c = await setup(),
    a = await ok(c)
  const view = { action: 'view', orderId: a.entityId, version: 1, approvedBy: demoManager }
  await restart(() => renameSync(file + '.contact-key', file + '.lost'))
  expect((await access(view)).phone).toBeUndefined()
  expect(await seal()).toBeUndefined()
  await restart(() => writeFileSync(file + '.contact-key', Buffer.alloc(32)))
  expect((await access(view)).phone).toBeUndefined()
  await restart(() => renameSync(file + '.lost', file + '.contact-key'))
  expect((await access(view)).phone).toBe(phone)
  sql("UPDATE contacts SET cipher='damaged'")
  expect((await access(view)).phone).toBeUndefined()
})

it('C02 C04 counter can omit, add, preserve or remove a number', async () => {
  const c = await setup()
  const r = { source: 'counter' as const, name: '小周', due: c.reservation.due }
  const orderId = (await ok({ ...c, reservation: r })).entityId
  const ref = { orderId, dayId: c.dayId, kind: 'changeMode' as const, mode: 'toGo' as const }
  const token = await seal('+1 (212) 555-0138')
  await ok({ ...ref, ...base(), version: 1, reservation: { ...r, token } })
  await ok({ ...ref, ...base(), version: 2, reservation: { ...r, name: '小林', keepContact: true } })
  const q = { action: 'view', orderId, version: 3, approvedBy: demoManager }
  expect((await access(q)).phone).toBe(phone)
  await ok({ ...ref, ...base(), version: 3, reservation: r })
  expect((await access({ ...q, version: 4 })).phone).toBeUndefined()
  expect((await state()).orders[0]?.collection).toMatchObject({ contact: false, tail: null })
})
