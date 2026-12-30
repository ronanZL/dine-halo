import { it, expect } from 'vitest'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { initialize } from '../src/platform/database.ts'
import { initializeIdentity, prepareSessionLookup } from '../src/modules/sessions/index.ts'
import { execute } from '../src/platform/commands.ts'
import { principalFor } from '../src/platform/principal.ts'
import type { Command } from '@dinehalo/contracts'

it('I07 · disabling the collector and server preserves cash and service history', async () => {
  const db = await initialize(':memory:')
  try {
    const base = (actor: string) => ({ actor, commandId: crypto.randomUUID(), terminal: 'POS-1' })
    const send = async (c: Command) => {
      const r = await execute(db, c, crypto.randomUUID(), 'relaxed')
      if (!r.ok) throw Error(r.error.code)
      return r.result
    }
    const worker = { active: 1, temporary: 0, pin: null }
    await db
      .insertInto('employees')
      .values([
        { ...worker, id: 'employee1', name: 'Pine', role: 'cashier' },
        { ...worker, id: 'employee2', name: 'Elm', role: 'server' },
      ])
      .execute()
    const dayId = (await send({ ...base('employee1'), kind: 'openDay' })).entityId
    const orderId = (
      await send({ ...base('employee2'), kind: 'seat', dayId, tableId: 'A03', guests: 1 })
    ).entityId
    const ref = { dayId, orderId }
    await send({
      ...base('employee2'),
      ...ref,
      kind: 'add',
      version: 1,
      code: 'C12',
      revision: 1,
      choices: ['egg', 'white'],
    })
    const portion = await db.selectFrom('portions').select('id').executeTakeFirstOrThrow()
    await send({ ...base('employee2'), ...ref, kind: 'send', version: 2, portionIds: [portion.id] })
    const check = await db.selectFrom('checks').selectAll().executeTakeFirstOrThrow()
    await send({
      ...base('employee1'),
      ...ref,
      kind: 'cash',
      version: 3,
      checkId: check.id,
      tendered: 1300,
    })
    await db.updateTable('employees').set({ active: 0 }).execute()
    expect(await db.selectFrom('payment_service').select('collected_by').execute()).toEqual([
      { collected_by: 'employee1' },
    ])
    expect(await db.selectFrom('service_origins').select('server').execute()).toEqual([
      { server: 'employee2' },
    ])
    expect(await db.selectFrom('payments').select(['paid', 'change']).execute()).toEqual([
      { paid: 1295, change: 5 },
    ])
  } finally {
    await db.destroy()
  }
})

it('I06 I07 · a stale operator cannot submit a prepared transaction or replay after logout', async () => {
  const root = fileURLToPath(new URL('../../../.local/test/', import.meta.url))
  mkdirSync(root, { recursive: true })
  const path = mkdtempSync(root + 'principal-') + '/test.sqlite'
  const db = await initialize(path)
  try {
    const identity = await initializeIdentity(db, path)
    const lookup = await prepareSessionLookup(db, path)
    const job = { kind: 'identity', device: '', token: '', commandId: 'setup' } as const
    const { secret } = await identity({
      ...job,
      input: { v: 1, action: 'setup', name: 'Pine', newPin: '5082', confirm: '5082' },
    })
    const { result } = await identity({
      ...job,
      device: secret!,
      input: { v: 1, action: 'login', pin: '5082' },
    })
    if (!result.ok || !result.token || !result.session || !secret) throw Error('login')
    const auth = principalFor(lookup, secret, result.token)
    const command = {
      kind: 'openDay',
      commandId: 'open',
      actor: result.session.employeeId,
      terminal: 'POS-' + result.session.deviceId,
    } as const
    const submit = (id: string) => execute(db, { ...command, commandId: id }, 'request', 'relaxed', auth)
    expect(await submit('open')).toMatchObject({ ok: true })
    expect(
      await execute(
        db,
        { ...command, actor: 'Demo Chen', commandId: 'other' },
        'request',
        'relaxed',
        auth,
      ),
    ).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } })
    await identity({ ...job, device: secret, token: result.token, input: { v: 1, action: 'logout' } })
    for (const id of ['open', 'new'])
      expect(await submit(id)).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } })
    expect(
      await db
        .selectFrom('audit')
        .select(['actor', 'terminal'])
        .where('outcome', '=', 'success')
        .execute(),
    ).toEqual([{ actor: command.actor, terminal: command.terminal }])
  } finally {
    await db.destroy()
  }
})
