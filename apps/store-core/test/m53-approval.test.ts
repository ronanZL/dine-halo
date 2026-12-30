import { it, expect } from 'vitest'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { createServer } from '../src/server.ts'
import { localMinute } from '@dinehalo/domain-primitives'
import type { ApprovalMode, State } from '@dinehalo/contracts'

async function withOwner(
  test: (ctx: {
    sql: Database.Database
    state: () => Promise<State>
    post: (path: string, payload: object, id?: string) => Promise<ReturnType<typeof JSON.parse>>
  }) => Promise<void>,
  approvalMode: ApprovalMode = 'relaxed',
) {
  const root = fileURLToPath(new URL('../../../.local/test/', import.meta.url))
  mkdirSync(root, { recursive: true })
  const dbPath = mkdtempSync(root + 'approve-') + '/store.sqlite'
  const app = await createServer({ dbPath, store: true, approvalMode })
  const sql = new Database(dbPath)
  try {
    const setup = await app.inject({
      url: '/api/identity',
      method: 'POST',
      payload: { v: 1, action: 'setup', name: 'Pine', newPin: '0582', confirm: '0582' },
    })
    const cookie = setup.cookies[0]!.name + '=' + setup.cookies[0]!.value
    const login = await app.inject({
      url: '/api/identity',
      method: 'POST',
      headers: { cookie },
      payload: { v: 1, action: 'login', pin: '0582' },
    })
    const headers = { 'x-store-version': '1', cookie, authorization: 'Bearer ' + login.json().token }
    const state = async () => (await app.inject({ url: '/api/state', headers })).json()
    const post = async (path: string, payload: object, id = '') =>
      (
        await app.inject({
          method: 'POST',
          url: '/api/' + path,
          headers: { ...headers, ...(id ? { 'x-approval-id': id } : {}) },
          payload,
        })
      ).json()
    await test({ sql, state, post })
  } finally {
    sql.close()
    await app.close()
  }
}

it('A11 links rejected verifications only to existing orders without saving PINs or raw requests', () =>
  withOwner(async ({ sql, post }) => {
    const day = (await post('commands', { kind: 'openDay', commandId: 'open' })).result.entityId
    const order = (
      await post('commands', { kind: 'seat', dayId: day, commandId: 'seat', tableId: 'A03', guests: 1 })
    ).result.entityId
    for (const orderId of [order, '5551234567']) {
      const input = { action: 'view', orderId, version: 1 }
      const { id } = await post('approval', {
        action: 'begin',
        route: 'contact',
        input,
        scopes: ['manager'],
      })
      expect((await post('approval', { action: 'verify', id, pin: '7631' })).error.code).toBe(
        'PIN_INVALID',
      )
    }
    expect(
      sql.prepare("SELECT target,detail FROM identity_audit WHERE action='approval' ORDER BY seq").all(),
    ).toEqual([
      { target: order, detail: 'PIN_INVALID' },
      { target: '', detail: 'PIN_INVALID' },
    ])
    expect(await post('audit', { day, order, outcome: 'failure' })).toMatchObject({
      ok: true,
      rows: [{ action: 'approval', target: order, reason: 'PIN_INVALID', approver: '' }],
    })
    expect((await post('audit', { order: '5551234567' })).rows).toEqual([])
    expect((await post('audit', { outcome: 'failure' })).rows).toHaveLength(2)
  }))

it.each(['strict', 'tiered', 'relaxed'] as const)(
  'A04 · %s void plus stock return is atomic and audited once per scope',
  (mode) =>
    withOwner(async ({ sql, post, state }) => {
      sql.exec("UPDATE stock_pools SET remaining=1 WHERE id='general-tso'")
      const dayId = (await post('commands', { kind: 'openDay', commandId: 'open' })).result.entityId
      const orderId = (
        await post('commands', { kind: 'seat', dayId, commandId: 'seat', tableId: 'A03', guests: 1 })
      ).result.entityId
      const ref = { dayId, orderId }
      const portionId = (
        await post('commands', {
          ...ref,
          kind: 'add',
          commandId: 'add',
          code: 'C12',
          choices: ['egg', 'white'],
          version: 1,
          revision: 1,
        })
      ).result.portionId
      expect(
        (
          await post('commands', {
            ...ref,
            kind: 'send',
            commandId: 'send',
            version: 2,
            portionIds: [portionId],
          })
        ).ok,
      ).toBe(true)
      const stock = async () => (await state()).stock.find((s) => s.code === 'D12')!.remaining
      expect(await stock()).toBe(0)
      const input = {
        ...ref,
        commandId: 'void',
        kind: 'cancelPortion',
        version: 3,
        portionId,
        reason: 'cancel',
        restock: { reason: 'unused', unprepared: true },
      }
      const authorize = async (scopes: string[]) => {
        const { id } = await post('approval', { action: 'begin', route: 'command', input, scopes })
        expect((await post('approval', { action: 'verify', id, pin: '0582' })).ok).toBe(true)
        return id
      }
      const partial = await authorize(['manager'])
      expect((await post('commands', input, partial)).error.code).toBe('RESTOCK_APPROVAL_REQUIRED')
      expect(await stock()).toBe(0)
      const scopes = mode === 'relaxed' ? ['restock'] : ['manager', 'restock']
      const id = await authorize(scopes)
      const receipt = await post('commands', input, id)
      expect(receipt.ok).toBe(true)
      expect(await post('commands', input)).toEqual(receipt)
      expect(await stock()).toBe(1)
      expect(
        sql
          .prepare("SELECT action FROM identity_audit WHERE action LIKE 'approval:%' ORDER BY action")
          .all(),
      ).toEqual(scopes.map((s) => ({ action: 'approval:' + s })))
    }, mode),
)
it('A06 A09 A10 · self-approval requires explicit commit, rolls back, replays and changes mode', () =>
  withOwner(async ({ sql, state, post }) => {
    const initial = await state()
    const input = {
      kind: 'settings',
      commandId: 'settings1',
      version: 0,
      revision: 1,
      reason: 'policy',
      data: { ...initial.settings![0]!.data, approvalMode: 'strict' },
    }
    const begin = async () => {
      const response = await post('approval', {
        action: 'begin',
        route: 'command',
        input,
        scopes: ['manager'],
      })
      expect(response.ok).toBe(true)
      const id = response.id
      expect((await post('approval', { action: 'verify', id, pin: '0582' })).ok).toBe(true)
      return id
    }
    expect((await post('commands', input)).error.code).toBe('APPROVAL_REQUIRED')
    let id = await begin()
    expect((await state()).store.approvalMode).toBe('relaxed')
    expect((await post('commands', { ...input, commandId: 'other' }, id)).ok).toBe(false)
    id = await begin()
    sql.exec(
      "CREATE TRIGGER broken BEFORE INSERT ON audit WHEN NEW.outcome='success' BEGIN SELECT RAISE(ABORT,'fault'); END",
    )
    expect((await post('commands', input, id)).error.code).toBe('INTERNAL')
    expect(sql.prepare('SELECT count(*) AS n FROM settings').get()).toEqual({ n: 0 })
    expect(
      sql
        .prepare("SELECT count(*) AS n FROM identity_audit WHERE action LIKE 'approval:%' AND success=1")
        .get(),
    ).toEqual({ n: 0 })
    sql.exec('DROP TRIGGER broken')
    id = await begin()
    const receipt = await post('commands', input, id)
    expect(receipt).toMatchObject({ ok: true })
    expect((await state()).store.approvalMode).toBe('strict')
    expect(await post('commands', input)).toEqual(receipt)
    expect((await post('commands', { ...input, reason: 'changed' })).error.code).toBe('COMMAND_MISMATCH')
    expect((await post('commands', { ...input, commandId: 'again' }, id)).ok).toBe(false)
    expect((await post('audit', {})).ok).toBe(true)
    expect(
      sql.prepare("SELECT count(*) AS n FROM audit WHERE outcome='success' AND kind='settings'").get(),
    ).toEqual({ n: 1 })
  }))

it('A08 A11 · viewing and copying require separate approvals and leave no clear number in logs', () =>
  withOwner(async ({ sql, state, post }) => {
    const phone = '2125550138',
      zone = 'America/New_York'
    const now = new Date()
    sql
      .prepare('UPDATE stores SET cutoff=?')
      .run((Number(localMinute(now, zone).slice(11, 13)) + 12) % 24)
    const dayId = (await post('commands', { kind: 'openDay', commandId: 'o' })).result.entityId
    const { token } = await post('contact', { action: 'seal', phone })
    const orderId = (
      await post('commands', {
        kind: 'quick',
        commandId: 'q',
        dayId,
        mode: 'toGo',
        code: 'D12',
        revision: 1,
        choices: [],
        reservation: {
          name: 'Pine',
          source: 'phone',
          due: localMinute(new Date(now.getTime() + 1200000), zone),
          token,
        },
      })
    ).result.entityId
    let previous = ''
    for (const action of ['view', 'copy']) {
      const input = { action, orderId, version: 1 }
      expect((await post('contact', input, previous)).error).toBe('APPROVAL_REQUIRED')
      const { id } = await post('approval', {
        action: 'begin',
        route: 'contact',
        input,
        scopes: ['manager'],
      })
      expect((await post('approval', { action: 'verify', id, pin: '0582' })).ok).toBe(true)
      expect((await post('contact', input, id)).phone).toBe(phone)
      expect((await post('contact', input, id)).phone).toBeUndefined()
      previous = id
    }
    expect(JSON.stringify(await state())).not.toContain(phone)
    const audit = JSON.stringify(await post('audit', { order: orderId }))
    expect(audit).not.toContain(phone)
    expect(audit).not.toContain(token)
  }))
