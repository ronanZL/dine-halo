import { it, expect } from 'vitest'
import { initialize } from '../src/platform/database.ts'
import { searchAudit } from '../src/modules/audit/index.ts'
import { sql } from 'kysely'

it('A11 resolves linked split targets, paginates tied timestamps and refuses raw details', async () => {
  const db = await initialize(':memory:', true)
  try {
    await db
      .insertInto('identity_audit')
      .values(
        Array.from({ length: 52 }, (_, i) => ({
          actor: 'emp',
          at: 1000,
          device: 'd',
          action: 'login',
          target: String(i),
          detail: 'sensitive-body',
          success: 1,
        })),
      )
      .execute()
    const first = await searchAudit(db, {})
    const last = await searchAudit(db, { offset: 50 })
    if (!first.ok || !last.ok) throw Error('unexpected rejection')
    expect(first.more).toBe(true)
    expect(first.rows).toHaveLength(50)
    expect(last.more).toBe(false)
    expect(last.rows.map((r) => r.seq)).toEqual([2, 1])
    expect(JSON.stringify(first)).not.toContain('sensitive-body')
    await sql`INSERT INTO audit(at,day_id,entity_id,actor,terminal,kind,command_id,request_id,outcome,detail)
      VALUES('2026-12-27T14:55:00.000Z',NULL,'split','emp','POS-front','split','cmd','request','success',
        ${JSON.stringify({ targets: ['order-one', { orderId: 'order-two' }] })})`.execute(db)
    for (const order of ['order-one', 'order-two']) {
      expect(await searchAudit(db, { order })).toMatchObject({ ok: true, rows: [{ target: 'split' }] })
    }
    expect(await searchAudit(db, { order: '%' })).toMatchObject({ ok: true, rows: [] })
  } finally {
    await db.destroy()
  }
})

it('A11 combines business and staff events, filters by service date and participants, and redacts fields', async () => {
  const db = await initialize(':memory:', true)
  try {
    await sql`INSERT INTO employees(id,name,role,active,temporary,pin) VALUES ('emp','Lee','cashier',1,0,'secret-hash'),('boss','Lin','manager',1,0,'other-secret')`.execute(
      db,
    )
    await sql`INSERT INTO identity_devices VALUES ('front','Front Desk','secret-device','{}')`.execute(
      db,
    )
    await sql`INSERT INTO days VALUES('day','2026-12-27','2026-12-27T12:00:00.000Z',NULL,NULL)`.execute(
      db,
    )
    const at = '2026-12-28T01:00:00.000Z'
    await sql`INSERT INTO audit(at,day_id,entity_id,actor,terminal,kind,command_id,request_id,outcome,detail)
 VALUES (${at},'day','order-abc','emp','POS-front','cancelPortion','cmd','request','success',
 ${JSON.stringify({ approvedBy: 'boss', reason: 'Returned +1 (212) 555-0138', request: { pin: '8451', code: 'private-code' }, token: 'private-token' })}),
 (${at},'day','order-abc','emp','POS-front','cash','cmd2','request2','failure','FORBIDDEN'),
 (${at},'day','order-abc','emp','POS-front','contact','cmd3','request3','success','查看号码 · boss')`.execute(
      db,
    )
    await db
      .insertInto('identity_audit')
      .values({
        at: Date.parse(at) + 1,
        action: 'update',
        actor: 'boss',
        target: 'emp',
        device: 'front',
        success: 1,
        detail: JSON.stringify({
          before: { role: 'server', pin: '3968' },
          after: { role: 'cashier' },
          reason: 'promotion',
        }),
      })
      .execute()
    const list = async (filters: unknown) => {
      const result = await searchAudit(db, filters)
      if (!result.ok) throw Error('unexpected rejection')
      return result.rows
    }
    const rows = await list({ day: '2026-12-27', terminal: 'front desk', employee: 'lee' })
    expect(rows).toHaveLength(4)
    expect(rows[0]).toMatchObject({ action: 'update', reason: 'promotion' })
    expect(rows[0]?.changes).toContain('cashier')
    expect(JSON.stringify(rows)).not.toMatch(/secret|8451|3968|private|0138/)
    expect(await list({ employee: 'Lin', order: 'order-abc', outcome: 'success' })).toHaveLength(2)
    for (const [route, target] of [
      ['contact', 'order-abc'],
      ['command', 'cmd'],
    ]) {
      await db
        .insertInto('identity_audit')
        .values({
          action: 'approval:manager',
          actor: 'emp',
          device: 'front',
          at: Date.parse(at),
          target: 'private-grant',
          success: 1,
          detail: JSON.stringify({ approver: 'boss', route, target }),
        })
        .execute()
    }
    const approved = await list({ employee: 'Lin', order: 'order-abc', outcome: 'success' })
    expect(approved).toHaveLength(4)
    expect(approved.filter((row) => row.action === 'approval:manager')).toHaveLength(2)
    expect(JSON.stringify(approved)).not.toContain('private-grant')
    expect(approved.filter((row) => row.commandId === 'cmd')).toHaveLength(2)
    expect(await list({ day: '2026-12-28' })).toEqual([])
    expect(await list({ terminal: 'front', outcome: 'failure' })).toMatchObject([
      { reason: 'FORBIDDEN' },
    ])
    for (const invalid of [
      { unknown: 1 },
      null,
      [],
      { day: 2 },
      { outcome: 'oops' },
      { offset: -1 },
      { employee: 'a'.repeat(129) },
    ])
      expect(await searchAudit(db, invalid)).toEqual({ ok: false, error: 'INVALID' })
  } finally {
    await db.destroy()
  }
})
