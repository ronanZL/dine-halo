import { sql as statement } from 'kysely'
import { it, expect } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { initialize } from '../src/platform/database.ts'
import { m10, m10External, acceptWeb, guardSource } from '../src/modules/m10/index.ts'
import { openDay } from '../src/modules/business-day/index.ts'

it('M10-03 M10-04 M11-04 one external reference, independent attempts and atomic kitchen posting', async () => {
  mkdirSync('.local/test', { recursive: true })
  const db = await initialize(join(mkdtempSync('.local/test/m10-'), 'db.sqlite'))
  try {
    const ctx = {
      actor: 'Demo Lin',
      terminal: 'POS-one',
      role: 'owner' as const,
      requestId: randomUUID(),
    }
    const run = (action: string, args: object = {}, id = randomUUID()) =>
      m10(db, { action, commandId: id, ...args }, ctx)
    const at = new Date().toISOString()
    const day = (await db.transaction().execute((tx) => openDay(tx, at))).entityId
    const source = { platform: 'sample', ref: 'A-1', total: 1800, proof: 'TEST-1' }
    const receipt = await run('receive', source)
    expect(receipt.status).toBe(200)
    expect(receipt.body).toMatchObject({ duplicate: false })
    const again = await run('receive', source)
    expect(again.status).toBe(200)
    expect(again.body).toEqual({ key: (receipt.body as { key: string }).key, duplicate: true })
    expect((await run('receive', { ...source, total: 1900 })).status).toBe(409)
    const id = (receipt.body as { key: string }).key
    const lines = [{ code: 'C12', choices: ['egg', 'white'], revision: 1 }]
    expect((await run('accept', { key: id, lines })).status).toBe(409)
    expect(await db.selectFrom('orders').selectAll().execute()).toHaveLength(0)
    const token = randomUUID()
    const args = { key: id, lines, reason: 'confirmed' }
    const ok = await run('accept', args, token)
    expect(ok.status).toBe(200)
    expect(await run('accept', args, token)).toEqual(ok)
    expect((await run('accept', { ...args, reason: 'other' }, token)).status).toBe(409)
    expect(await db.transaction().execute((tx) => m10External(tx, day))).toMatchObject([
      { principal: 1295, external: 1800 },
    ])
    const web = {
      id: 'WEB-1',
      name: 'Guest',
      lines,
      total: 1295,
      prepaid: false,
      due: new Date(Date.now() + 300000).toISOString(),
    }
    const accept = () => db.transaction().execute((tx) => acceptWeb(tx, web, ctx, at))
    const first = await accept()
    expect(await accept()).toEqual(first)
    expect(await db.selectFrom('orders').selectAll().execute()).toHaveLength(2)
    expect((await run('pause', { source: 'phone', paused: true })).status).toBe(200)
    await expect(
      db.transaction().execute((tx) =>
        guardSource(tx, {
          kind: 'quick',
          mode: 'toGo',
          dayId: day,
          commandId: randomUUID(),
          terminal: ctx.terminal,
          ...lines[0]!,
          reservation: { source: 'phone', name: 'Guest', due: web.due },
        }),
      ),
    ).rejects.toThrow()
  } finally {
    await db.destroy()
  }
})

import { initContacts, accessContact } from '../src/platform/contacts.ts'
import { guardPickup, syncKitchen } from '../src/modules/kitchen/index.ts'
import { dispatch } from '../src/dispatch.ts'
import { closeDay } from '../src/modules/business-day/index.ts'
import { localMinute, type OrderId } from '@dinehalo/domain-primitives'
import type { Command } from '@dinehalo/contracts'
import { vi } from 'vitest'

it('M13 C · four sources share one kitchen and pickup gate, platform payment excluded from cash', async () => {
  const path = join(mkdtempSync('.local/test/m10-'), 'test.sqlite')
  const db = await initialize(path)
  await statement`update m8_policy set legacy=1`.execute(db)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2030-03-11T16:00:00Z'))
  const ctx = { actor: 'Demo Lin', terminal: 'POS-one', role: 'owner' as const, requestId: randomUUID() }
  const run = (action: string, args: object = {}) =>
    m10(db, { action, commandId: randomUUID(), ...args }, ctx)
  try {
    await initContacts(db, path)
    const at = new Date().toISOString()
    const due = new Date(Date.now() + 300000)
    const dayId = (await db.transaction().execute((tx) => openDay(tx, at))).entityId
    const base = () => ({ commandId: randomUUID(), terminal: ctx.terminal, dayId, actor: ctx.actor })
    const item = { code: 'C12', choices: ['egg', 'white'], revision: 1 }
    const raw = (c: Command) =>
      db.transaction().execute(async (tx) => {
        if (c.kind === 'send')
          await tx
            .insertInto('commands')
            .values({ id: c.commandId, fingerprint: 'fixture', result: null })
            .execute()
        if (c.kind === 'pickup') await guardPickup(tx, c, Date.now())
        const result = await dispatch(tx, c, at, 'strict')
        if (c.kind === 'send') await syncKitchen(tx, c, at)
        return result
      })
    const { token } = await accessContact(
      db,
      { action: 'seal', terminal: ctx.terminal, phone: '2125550101' },
      randomUUID(),
    )
    const ids: string[] = []
    for (const source of ['counter', 'phone'] as const) {
      const reservation = {
        source,
        name: 'Guest',
        due: localMinute(due, 'America/New_York'),
        ...(token && source === 'phone' ? { token } : {}),
      }
      const created = await raw({ ...base(), kind: 'quick', mode: 'toGo', reservation, ...item })
      await raw({
        ...base(),
        kind: 'send',
        orderId: created.entityId,
        version: 1,
        portionIds: [created.portionId!],
      })
      ids.push(created.entityId)
    }
    const platform = { platform: 'sample', ref: 'M13', proof: 'ref', total: 1800 }
    const rejected = await run('receive', { ...platform, ref: 'reject' })
    const failed = (rejected.body as { key: string }).key
    expect((await run('reject', { key: failed, reason: '无法制作' })).status).toBe(200)
    expect((await run('refund', { key: failed, proof: 'refund-12' })).status).toBe(200)
    const { key } = (await run('receive', platform)).body as { key: string }
    const paid = await run('accept', { key, lines: [item], reason: 'guest confirmed' })
    expect(paid.status).toBe(200)
    ids.push((paid.body as { orderId: string }).orderId)
    const web = {
      id: 'W',
      lines: [item],
      name: 'Guest',
      total: 1295,
      due: due.toISOString(),
      prepaid: false,
    }
    await expect(
      db.transaction().execute((tx) => acceptWeb(tx, { ...web, due: at }, ctx, at)),
    ).rejects.toThrow()
    ids.push((await db.transaction().execute((tx) => acceptWeb(tx, web, ctx, at))).orderId)
    expect(
      new Set((await db.selectFrom('quick_sessions').select('pickup').execute()).map((q) => q.pickup))
        .size,
    ).toBe(4)
    expect((await run('configure', { zips: ['10001'], minimum: 1200, fee: 200 })).status).toBe(200)
    const phone = ids[1]!
    const dest = { orderId: phone, version: 2, address: '22 Example Street' }
    expect((await run('delivery', { ...dest, zip: '99999' })).status).toBe(409)
    expect((await run('delivery', { ...dest, zip: '10001' })).status).toBe(200)
    expect(JSON.stringify((await run('board')).body)).not.toContain(dest.address)
    await db
      .insertInto('employees')
      .values({ id: ctx.actor, name: 'Demo', role: 'owner', active: 1, temporary: 0, pin: null })
      .execute()
    expect((await run('assign', { orderId: phone, version: 1, driver: ctx.actor })).status).toBe(200)
    expect((await run('address', { orderId: phone, version: 2 })).body).toMatchObject({
      address: dest.address,
    })
    for (const id of ids) {
      const orderId = id as OrderId
      const row = await db
        .selectFrom('orders as o')
        .innerJoin('checks as c', 'c.order_id', 'o.id')
        .select(['o.version', 'c.id', 'o.status'])
        .where('o.id', '=', orderId)
        .executeTakeFirstOrThrow()
      let version: number = row.version
      if (row.status !== 'paid')
        version = (
          await raw({ ...base(), kind: 'cash', orderId, version, checkId: row.id, tendered: 1295 })
        ).version!
      await expect(raw({ ...base(), kind: 'pickup', step: 'ready', orderId, version })).rejects.toThrow()
      await db
        .updateTable('kitchen_work')
        .set({ progress: 'completed', checked: 1 })
        .where('order_id', '=', orderId)
        .execute()
      version = (await raw({ ...base(), kind: 'pickup', step: 'ready', orderId, version })).version!
      const collect = () => raw({ ...base(), kind: 'pickup', step: 'collect', orderId, version })
      if (id === phone) {
        await expect(collect()).rejects.toThrow()
        expect((await run('depart', { orderId, version: 2 })).status).toBe(200)
        expect((await run('failed', { orderId, version: 3, reason: 'closed' })).status).toBe(200)
        expect((await run('delivered', { orderId, version: 4, pickup: 2, cash: 200 })).status).toBe(409)
        await run('assign', { orderId, version: 4, driver: ctx.actor })
        await run('depart', { orderId, version: 5 })
        expect((await run('delivered', { orderId, version: 6, pickup: 2, cash: 200 })).status).toBe(200)
      } else await collect()
      await expect(collect()).rejects.toThrow()
    }
    await db.transaction().execute((tx) => closeDay(tx, dayId, at, { ...base(), kind: 'closeDay' }))
    expect(
      (await statement<{ net: number }>`select net from m9_events where kind='deliveryFee'`.execute(db))
        .rows,
    ).toEqual([{ net: 200 }])
    const day = await db.selectFrom('days').select('report').executeTakeFirstOrThrow()
    expect(JSON.parse(day.report!)).toMatchObject({
      orders: 4,
      due: 5180,
      net: 4085,
      sources: { external: 1800, principal: 1295, fees: 200 },
    })
  } finally {
    vi.useRealTimers()
    await db.destroy()
  }
})
