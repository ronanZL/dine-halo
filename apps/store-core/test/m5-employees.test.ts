import { beforeEach, afterEach, expect, it } from 'vitest'
import { createHmac, randomBytes } from 'node:crypto'
import { sql } from 'kysely'
import type { IdentityInput, PinLength } from '@dinehalo/contracts'
import { initialize } from '../src/platform/database.ts'
import type { DB } from '../src/platform/schema.ts'
import { manageEmployee } from '../src/modules/identity/index.ts'

let db: DB
const key = randomBytes(32)
const digest = (pin: string) => createHmac('sha256', key).update(pin).digest('hex')
const admin = { v: 1, reason: 'staffing', adminPin: '0742' } as const
const create = {
  ...admin,
  action: 'create',
  role: 'server',
  name: 'Lee',
  temporary: true,
  newPin: '0583',
  confirm: '0583',
} as const
const resize = { ...admin, action: 'resize', length: 6, newPin: '058217', confirm: '058217' } as const
const reset = {
  ...admin,
  action: 'reset',
  employeeId: 's',
  temporary: false,
  newPin: '0583',
  confirm: '0583',
} as const
const employee = (id: string) =>
  db.selectFrom('employees').selectAll().where('id', '=', id).executeTakeFirstOrThrow()
async function run(input: IdentityInput, id = 'o', now = 1000, length: PinLength = 4) {
  const actor = await employee(id)
  return db.transaction().execute((tx) => manageEmployee(tx, input, actor, length, now, digest))
}
beforeEach(async () => {
  db = await initialize(':memory:')
  await db
    .insertInto('identity_config')
    .values({ id: 1, length: 4, key_check: 'check', recovery: 'test' })
    .execute()
  await db
    .insertInto('employees')
    .values([
      { id: 'o', name: 'Owner', role: 'owner', active: 1, temporary: 0, pin: digest('0742') },
      { id: 'm', name: 'Manager', role: 'manager', active: 1, temporary: 0, pin: digest('6837') },
      { id: 's', name: 'Lee', role: 'server', active: 1, temporary: 0, pin: digest('2580') },
    ])
    .execute()
})
afterEach(async () => {
  await db?.destroy()
})

it('I02 creates distinct employees and protects the manager and owner roles', async () => {
  const result = await run(create, 'm')
  expect(result.target).not.toBe('s')
  expect(result.detail).not.toContain(create.newPin)
  expect(result.detail).not.toContain(digest(create.newPin))
  expect(await employee(result.target)).toMatchObject({
    name: 'Lee',
    temporary: 1,
    pin: digest(create.newPin),
  })
  await expect(run(create, 'm')).rejects.toMatchObject({ code: 'PIN_UNAVAILABLE' })
  await expect(run({ ...create, role: 'manager' }, 'm')).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(run({ ...reset, employeeId: 'm' }, 'm')).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(run({ ...admin, action: 'disable', employeeId: 'o' })).rejects.toMatchObject({
    code: 'FORBIDDEN',
  })
  await expect(run(reset, 's')).rejects.toMatchObject({ code: 'FORBIDDEN' })
  const promote = { ...admin, action: 'update', employeeId: 's', name: 'Lee', role: 'manager' } as const
  await expect(run(promote, 'm')).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await run(promote)
  expect((await employee('s')).role).toBe('manager')
})

it('I07 disabled employees only return via reset, and PIN reservation ends at 90 days', async () => {
  await run({ ...admin, action: 'disable', employeeId: 's' }, 'm')
  expect(await employee('s')).toMatchObject({ active: 0, pin: null })
  const old = { ...create, newPin: '2580', confirm: '2580' }
  await run(reset, 'm')
  expect(await employee('s')).toMatchObject({ active: 1, temporary: 0 })
  const until = 1000 + 90 * 86400000
  await expect(run(old, 'm', until - 1)).rejects.toMatchObject({ code: 'PIN_UNAVAILABLE' })
  await run(old, 'm', until)
})

it('I06 force logout revokes sessions and issued codes without unpairing the terminal', async () => {
  await db
    .insertInto('identity_devices')
    .values({ id: 'd', name: 'Front', secret: 'test', limits: '{}' })
    .execute()
  await db
    .insertInto('identity_sessions')
    .values({ token: 'abc', device_id: 'd', employee_id: 'm', expires: 5000 })
    .execute()
  await db
    .insertInto('identity_pairs')
    .values({ code: 'test', name: 'Other', expires: 5000, issuer: 'm' })
    .execute()
  const action = { ...admin, action: 'forceLogout', employeeId: 'm', reason: 'lost 0742' } as const
  await expect(run(action, 'm')).rejects.toMatchObject({ code: 'FORBIDDEN' })
  const result = await run(action)
  expect(result.detail).not.toContain(admin.adminPin)
  expect(await db.selectFrom('identity_sessions').selectAll().execute()).toHaveLength(0)
  expect(await db.selectFrom('identity_pairs').selectAll().execute()).toHaveLength(0)
  expect(await db.selectFrom('identity_devices').selectAll().execute()).toHaveLength(1)
})

it('I04 temporary PIN holders must choose a different PIN before managing anyone', async () => {
  await run({ ...reset, employeeId: 'm', temporary: true })
  await expect(run(create, 'm')).rejects.toMatchObject({ code: 'FORBIDDEN' })
  const change = { v: 1, action: 'changePin', pin: '0583', newPin: '0583', confirm: '0583' } as const
  await expect(run(change, 'm')).rejects.toMatchObject({ code: 'PIN_UNAVAILABLE' })
  await run({ ...change, newPin: '2078', confirm: '2078' }, 'm')
  expect(await employee('m')).toMatchObject({ temporary: 0, pin: digest('2078') })
})

it('I04 changes length only after close with no unresolved receipts', async () => {
  await expect(run(resize, 'm')).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await sql`INSERT INTO days(id,date,opened) VALUES ('day','2026-01-01','now')`.execute(db)
  await expect(run(resize)).rejects.toMatchObject({ code: 'DAY_ACTIVE' })
  await sql`UPDATE days SET closed='later', report='{}'`.execute(db)
  await sql`INSERT INTO audit(at,day_id,entity_id,actor,terminal,kind,command_id,request_id,outcome,detail)
    VALUES('now','day','order','s','test','cash','c1','r1','success','{"requireReceipt":true,"paymentId":"p1"}')`.execute(
    db,
  )
  await expect(run(resize)).rejects.toMatchObject({ code: 'DAY_ACTIVE' })
  expect((await employee('o')).pin).toBe(digest('0742'))
})

it('I04 resizes both ways atomically, skipping inactive staff and keeping secrets out of audit', async () => {
  await run({ ...admin, action: 'disable', employeeId: 's' })
  await sql`CREATE TRIGGER fail_resize BEFORE UPDATE ON identity_config BEGIN SELECT RAISE(ABORT,'test'); END`.execute(
    db,
  )
  await expect(run(resize)).rejects.toThrow()
  expect((await employee('o')).pin).toBe(digest('0742'))
  await sql`DROP TRIGGER fail_resize`.execute(db)
  const result = await run(resize)
  expect(result.temporaryPins).toHaveLength(1)
  const temporary = result.temporaryPins![0]!
  expect(temporary).toMatchObject({ id: 'm', name: 'Manager', role: 'manager' })
  expect(temporary.pin).toMatch(/^\d{6}$/)
  expect(result.detail).not.toContain(temporary.pin)
  expect(await employee('m')).toMatchObject({ temporary: 1, pin: digest(temporary.pin) })
  expect(await employee('s')).toMatchObject({ active: 0, pin: null })
  await run({ ...resize, length: 4, newPin: '0853', confirm: '0853' }, 'o', 2000, 6)
  expect((await employee('o')).pin).toBe(digest('0853'))
  expect(
    (await db.selectFrom('identity_config').select('length').executeTakeFirstOrThrow()).length,
  ).toBe(4)
})
