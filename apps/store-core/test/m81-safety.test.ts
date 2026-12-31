import { createServer } from '../src/server.ts'
import { testDirectory } from './upgrade-fixture.ts'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { sql } from 'kysely'
import { initialize } from '../src/platform/database.ts'
import { m8, beforeShift, activeDrawer } from '../src/modules/m8/index.ts'
import { openDay } from '../src/modules/business-day/index.ts'

it('M8.1 new stores require an assigned shift, upgraded stores opt in once', async () => {
  const db = await initialize(':memory:')
  try {
    await db
      .insertInto('employees')
      .values({ id: 'staff', name: 'Staff', active: 1, temporary: 0, role: 'cashier', pin: null })
      .execute()
    const at = new Date().toISOString()
    const day = (await db.transaction().execute((tx) => openDay(tx, at))).entityId
    const attempt = () =>
      db.transaction().execute((tx) =>
        beforeShift(
          tx,
          {
            commandId: 'x',
            kind: 'cash',
            terminal: 'POS-01',
            dayId: day,
            orderId: 'o',
            version: 1,
            checkId: 'c',
            tendered: 200,
          },
          at,
        ),
      )
    await expect(attempt()).rejects.toThrow('SHIFT_REQUIRED')
    await expect(
      db.transaction().execute((tx) =>
        beforeShift(
          tx,
          {
            kind: 'takePayment',
            commandId: 'card',
            terminal: 'POS-01',
            dayId: day,
            planId: 'c',
            quote: '1',
            method: 'card',
            tip: 0,
            tendered: 0,
            scenario: 'success',
            shares: [{ billId: 'c', principal: 500 }],
          },
          at,
        ),
      ),
    ).resolves.toBeUndefined()
    await sql`UPDATE m8_policy SET legacy=1`.execute(db)
    await expect(attempt()).resolves.toBeUndefined()
    expect(await db.transaction().execute((tx) => activeDrawer(tx, 'staff', 'POS-01'))).toMatchObject({
      account: '',
      legacy: true,
    })
  } finally {
    await db.destroy()
  }
})

it('M8.1 validates template, expense boundaries, duplicate confirmation and original receipt', async () => {
  const db = await initialize(':memory:')
  const owner = { actor: 'boss', terminal: 'POS-01', requestId: 'req', role: 'owner' } as const
  const staff = { ...owner, actor: 'staff', role: 'cashier' } as const
  const id = () => crypto.randomUUID()
  try {
    const day = (await db.transaction().execute((tx) => openDay(tx, new Date().toISOString()))).entityId
    const template = {
      action: 'template',
      revision: 0,
      id: id(),
      mode: 'station',
      day: 'policy',
      owner: 'staff',
      threshold: 1,
      blind: true,
    }
    expect((await m8(db, template, staff)).status).toBe(403)
    expect((await m8(db, template, owner)).status).toBe(200)
    expect((await m8(db, { action: 'view' }, owner)).body).toMatchObject({
      template: { threshold: 1, owner: 'staff', blind: true },
    })
    expect(
      (await m8(db, { action: 'open', id: id(), day, account: 'A', amount: 50000, revision: 0 }, owner))
        .status,
    ).toBe(200)
    const spend = {
      id: id(),
      action: 'expense',
      account: 'A',
      amount: 5000,
      reason: 'bus',
      category: 'transport',
      revision: 1,
      day,
    }
    expect((await m8(db, { ...spend, category: 'bad' }, staff)).status).toBe(400)
    expect((await m8(db, { ...spend, amount: 5001 }, staff)).body).toMatchObject({
      error: 'APPROVAL_REQUIRED',
    })
    expect((await m8(db, spend, staff)).status).toBe(200)
    const next = { ...spend, revision: 2, id: id() }
    expect((await m8(db, next, staff)).body).toMatchObject({ error: 'SIMILAR', ref: spend.id })
    expect((await m8(db, { ...next, similarTo: spend.id }, staff)).status).toBe(200)
    const receipt = { action: 'receipt', id: spend.id }
    expect((await m8(db, receipt, staff)).body).toMatchObject({ found: true, result: { id: spend.id } })
    expect((await m8(db, receipt, owner)).body).toEqual({ found: false })
    const approve = vi.fn(async () => owner.actor)
    const large = { ...spend, id: id(), revision: 3, amount: 5001 }
    const result = await m8(db, large, { ...staff, approve })
    expect(result.status).toBe(200)
    expect(await m8(db, large, staff)).toEqual(result)
    expect(approve).toHaveBeenCalledOnce()
  } finally {
    await db.destroy()
  }
})

it('M8.1 binds the manager verification to one expense and records the approver', async () => {
  const app = await createServer({ dbPath: join(testDirectory(), 'store.sqlite'), store: true })
  try {
    const setup = await app.inject({
      method: 'POST',
      url: '/api/identity',
      payload: { v: 1, action: 'setup', name: 'Pine', newPin: '0582', confirm: '0582' },
    })
    const cookie = setup.cookies[0]!.name + '=' + setup.cookies[0]!.value
    const login = await app.inject({
      method: 'POST',
      url: '/api/identity',
      headers: { cookie },
      payload: { v: 1, action: 'login', pin: '0582' },
    })
    const headers = { 'x-store-version': '1', cookie, authorization: 'Bearer ' + login.json().token }
    const post = async (path: string, payload: object, approval = '') =>
      (
        await app.inject({
          method: 'POST',
          url: '/api/' + path,
          payload,
          headers: { ...headers, 'x-approval-id': approval },
        })
      ).json()
    const owner = (await post('m8', { action: 'view' })).employees[0].id
    const open = await post('m8', {
      action: 'open',
      id: 'start',
      drawerRevision: 0,
      mode: 'shared',
      day: 'new',
      account: '前台钱箱',
      revision: 0,
      amount: 20000,
      owner,
    })
    expect(open.ok).toBe(true)
    const input = {
      id: 'expense',
      day: open.day,
      revision: 1,
      action: 'expense',
      reason: 'bus',
      category: 'transport',
      amount: 5001,
      account: '前台钱箱',
    }
    const grant = async () => {
      const { id } = await post('approval', { action: 'begin', scopes: ['manager'], route: 'm8', input })
      expect((await post('approval', { action: 'verify', id, pin: '0582' })).ok).toBe(true)
      return id
    }
    expect((await post('m8', input)).error).toBe('APPROVAL_REQUIRED')
    expect((await post('m8', { ...input, amount: 6000 }, await grant())).error).toBe('APPROVAL_REQUIRED')
    const accepted = await post('m8', input, await grant())
    expect(accepted).toMatchObject({ ok: true, approver: owner })
    expect(await post('m8', input)).toEqual(accepted)
    const report = await post('m8', { action: 'view' })
    expect(report.entries).toHaveLength(2)
    expect(report.entries[1]).toMatchObject({ category: 'transport', approver: owner, amount: -5001 })
  } finally {
    await app.close()
  }
})

it('EX concurrent terminals serialize writes; lost receipts and 30 second warnings do not post twice', async () => {
  const db = await initialize(':memory:')
  const first = { actor: 'boss', role: 'owner' as const, terminal: 'POS-01', requestId: 'R1' }
  const second = { ...first, terminal: 'POS-02', requestId: 'R2' }
  const id = () => crypto.randomUUID()
  try {
    const day = (await db.transaction().execute((tx) => openDay(tx, new Date().toISOString()))).entityId
    const open = {
      day,
      id: id(),
      account: 'A',
      amount: 1000,
      revision: 0,
      action: 'open',
      owner: 'boss',
    }
    await m8(db, open, first)
    const losing = { ...open, id: id(), amount: 50, revision: 1, action: 'deposit', reason: 'float' }
    const winning = { ...losing, id: id() }
    const results = await Promise.all([m8(db, winning, first), m8(db, losing, second)])
    expect(results.map((r) => r.status)).toEqual([200, 409])
    const receipt = await m8(db, { action: 'receipt', id: winning.id }, first)
    expect(receipt.body).toEqual({ found: true, result: results[0]!.body })
    expect(await m8(db, winning, first)).toEqual(results[0])
    expect((await m8(db, { ...winning, amount: 100 }, first)).body).toMatchObject({
      error: 'COMMAND_MISMATCH',
    })
    const next = { ...losing, revision: 2 }
    expect((await m8(db, next, second)).body).toEqual({ error: 'SIMILAR', ref: winning.id })
    expect((await m8(db, { ...next, similarTo: id() }, second)).status).toBe(409)
    await sql`UPDATE m8_log SET at=${new Date(Date.now() - 31000).toISOString()} WHERE command=${winning.id}`.execute(
      db,
    )
    expect((await m8(db, next, second)).status).toBe(200)
    expect((await m8(db, { action: 'view' }, second)).body).toMatchObject({
      balances: [{ expected: 1100 }],
    })
  } finally {
    await db.destroy()
  }
})

it('M8.2 protects drawer bindings, policy versions, receipts and active shifts', async () => {
  const db = await initialize(':memory:')
  try {
    const ctx = { actor: 'mgr', terminal: 'POS-A', requestId: 'r', role: 'owner' as const }
    for (const id of ['A', 'B'])
      await db
        .insertInto('identity_devices')
        .values({ id, name: id, limits: '{}', secret: 'test' + id })
        .execute()
    const row = {
      id: 'front',
      account: 'Front',
      terminal: 'POS-A',
      enabled: true,
      amount: 10000,
      blind: false,
      threshold: 500,
    }
    const config = {
      action: 'drawers',
      id: crypto.randomUUID(),
      day: 'policy',
      revision: 0,
      allowServer: false,
      drawers: [row, { ...row, id: 'two', account: 'Back', terminal: 'POS-B' }],
    }
    const run = async (c: object, who: Parameters<typeof m8>[2] = ctx) => (await m8(db, c, who)).status
    expect(await run(config, { ...ctx, role: 'manager' })).toBe(403)
    expect(await run({ ...config, drawers: [row, { ...row, id: 'two', account: 'Other' }] })).toBe(409)
    expect(await run(config)).toBe(200)
    expect(await run(config)).toBe(200)
    const open = {
      action: 'open',
      id: crypto.randomUUID(),
      day: 'new',
      revision: 0,
      drawerRevision: 1,
      account: 'Front',
      amount: 9000,
      owner: 'mgr',
      mode: 'station',
    }
    expect(await run(open, { ...ctx, terminal: 'POS-B' })).toBe(409)
    expect(await run({ ...open, drawerRevision: 0 })).toBe(409)
    expect(await run({ ...open, mode: 'server' })).toBe(409)
    expect(await run(open)).toBe(200)
    const firstDay = (await m8(db, { action: 'view' }, ctx)).body as { day: string }
    expect(
      await run(
        { ...open, day: firstDay.day, id: crypto.randomUUID(), revision: 1, account: 'Back' },
        { ...ctx, terminal: 'POS-B' },
      ),
    ).toBe(200)
    expect(await run({ ...config, id: crypto.randomUUID(), revision: 1 })).toBe(409)
    const view = (await m8(db, { action: 'view' }, ctx)).body as { balances: unknown[] }
    expect(view.balances[0]).toMatchObject({ account: 'Front', threshold: 500, expected: 9000 })
  } finally {
    await db.destroy()
  }
})
