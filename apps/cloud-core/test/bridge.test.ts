import { it, expect, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { createCloud } from '../src/server.ts'
import { initialize } from '../../store-core/src/platform/database.ts'
import { catalog, current } from '../../store-core/src/modules/menu/index.ts'
import { m9, stageUpload } from '../../store-core/src/modules/m9/index.ts'
import { testDirectory, ok } from '../../store-core/test/upgrade-fixture.ts'
import { price } from '@dinehalo/pricing'

it.runIf(process.env.DINEHALO_TEST_PG)(
  'M13 A: reject mismatches, publish, accept once into M10 and roll back as a new release',
  async () => {
    const { app, provision } = await createCloud(process.env.DINEHALO_TEST_PG!)
    const store = randomUUID(),
      mgr = randomUUID(),
      host = randomUUID()
    const url = await app.listen({ host: '127.0.0.1', port: 0 })
    const db = await initialize(join(testDirectory(), 'bridge.sqlite'))
    try {
      await provision(store, mgr, host)
      vi.stubEnv('DINEHALO_CLOUD_TOKEN', host)
        .stubEnv('DINEHALO_CLOUD_URL', url)
        .stubEnv('DINEHALO_CLOUD_STORE', store)
        .stubEnv('DINEHALO_CLOUD_GENERATION', '1')
      const actor = 'boss',
        terminal = 'POS-01'
      await db
        .insertInto('employees')
        .values({ id: actor, role: 'owner', active: 1, name: 'Fiction', temporary: 0, pin: null })
        .execute()
      await ok(db, { commandId: randomUUID(), terminal, kind: 'openDay' })
      const post = async (action: string, payload: object) =>
        (
          await app.inject({
            method: 'POST',
            url: '/api/' + store + '/' + action,
            headers: { authorization: 'Bearer ' + mgr },
            payload,
          })
        ).json()
      const station = async (input: object = { action: 'sync' }) =>
        (await m9(db, input, { actor, terminal, role: 'owner', requestId: randomUUID() })).body
      const source = 'C12,左宗鸡,General Tso,1295,热档,200'
      const { menu } = await post('import', { source, format: 'csv' })
      menu.lunchHours = '* 00:00-24:00'
      const samples = [
        { code: 'C12', choices: ['egg', 'fried'], expected: ['hot', 'fried'], total: 1445 },
      ]
      const release = { menu, base: 0, approved: true, reason: 'verified', samples }
      expect((await post('preview', { menu, samples })).results[0]).toMatchObject({
        content: 'different',
        delta: 50,
      })
      expect((await post('publish', release)).ok).toBe(false)
      menu.products[0].fried = 150
      samples[0]!.expected = ['egg', 'fried']
      expect((await post('publish', release)).version).toBe(1)
      const toggle = (enabled: boolean) =>
        station({ action: 'toggle', enabled, commandId: randomUUID() })
      expect(await station({ action: 'connect' })).toMatchObject({
        version: 0,
        latest: 1,
        enabled: false,
        paused: true,
      })
      expect(await station({ action: 'applyMenu', version: 1 })).toMatchObject({
        version: 1,
        paused: true,
      })
      expect(await toggle(true)).toMatchObject({ enabled: true, paused: false })
      const due = new Date(Date.now() + 3600000).toISOString()
      const total = async () =>
        db
          .transaction()
          .execute(
            async (tx) =>
              price((await current(tx, due, await catalog(tx)))[0]!, samples[0]!.choices, 0).total,
          )
      expect(await total()).toBe(1445)
      const soldOut = async (remove: boolean) => {
        const revision = await db.transaction().execute(async (tx) => (await catalog(tx)).revision)
        await ok(db, {
          commandId: randomUUID(),
          terminal,
          actor,
          kind: 'override',
          revision,
          channel: 'web',
          target: 'C12',
          amount: null,
          minutes: 0,
          remove,
          approvedBy: actor,
          reason: 'Test availability',
        })
        await station({ action: 'retry' })
        return (await post('menu', { due })).offers[0].blocked
      }
      expect(await soldOut(false)).toBeTruthy()
      expect(await soldOut(true)).toBeFalsy()
      const id = randomUUID(),
        secret = randomUUID()
      const web = {
        name: 'Lin',
        due,
        lines: [{ code: 'C12', choices: samples[0]!.choices }],
        total: 1445,
        version: 1,
        id,
        secret,
        prepaid: false,
      }
      expect((await post('submit', { ...web, prepaid: true })).ok).toBe(false)
      expect((await post('submit', web)).status).toBe('pending')
      expect(await toggle(false)).toMatchObject({ paused: true })
      expect((await post('submit', { ...web, id: randomUUID() })).error).toBe('PAUSED')
      expect(await station()).toMatchObject({ items: [{ id }] })
      expect(await station()).toMatchObject({ items: [{ id }] })
      expect(await db.selectFrom('orders').select('id').execute()).toHaveLength(0)
      expect(await station({ action: 'accept', id })).toMatchObject({ ok: true })
      expect(await station({ action: 'accept', id })).toMatchObject({ ok: true })
      expect((await post('track', { id, secret })).status).toBe('accepted')
      expect(await db.selectFrom('orders').select('id').execute()).toHaveLength(1)
      // Inject the durable pickup milestones to isolate delivery of status changes from kitchen UI.
      const now = new Date().toISOString()
      await db.updateTable('pickups').set({ queued: now, ready: now }).execute()
      const original = globalThis.fetch
      vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
        if (url.endsWith('/progress')) throw new TypeError('test offline')
        return original(url, init)
      })
      expect(await station({ action: 'retry' })).toMatchObject({ paused: true, syncIssue: 'OFFLINE' })
      expect((await post('track', { id, secret })).status).toBe('accepted')
      vi.unstubAllGlobals()
      await station({ action: 'retry' })
      expect((await post('track', { id, secret })).status).toBe('ready')
      await db.updateTable('pickups').set({ collected: now, actor, terminal }).execute()
      await station({ action: 'retry' })
      expect((await post('track', { id, secret })).status).toBe('collected')
      menu.products[0].fried = 100
      expect((await post('publish', { ...release, base: 1, samples: [] })).version).toBe(2)
      expect(await station({ action: 'status' })).toMatchObject({ latest: 2, version: 1 })
      expect(await station({ action: 'applyMenu', version: 2 })).toMatchObject({ version: 2 })
      expect(await total()).toBe(1395)
      expect((await post('publish', { ...release, base: 2, rollback: 1 })).version).toBe(3)
      expect(await station({ action: 'applyMenu', version: 3 })).toMatchObject({ version: 3 })
      expect(await total()).toBe(1445)
      await ok(db, {
        commandId: randomUUID(),
        terminal,
        kind: 'changeLimit',
        previous: 5000,
        amount: 4900,
      })
      const batch = await stageUpload(db)
      expect(batch).toBeDefined()
      await batch!()
      const retry = await stageUpload(db)
      const commit = await retry!()
      await commit()
      expect(await stageUpload(db)).toBeUndefined()
      expect((await db.selectFrom('checks').select('due').executeTakeFirstOrThrow()).due).toBe(1445)
    } finally {
      vi.unstubAllGlobals()
      vi.unstubAllEnvs()
      await db.destroy()
      await app.close()
    }
  },
)
