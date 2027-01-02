import { it, expect } from 'vitest'
import { randomUUID } from 'node:crypto'
import { createCloud } from '../src/server.ts'
import { draft, trial } from '../src/menu.ts'

it('M9-06/07/08 catches equal-total soup swaps and missing evidence', () => {
  const { menu, issues } = draft('C12,左宗鸡,General Tso,1295,hot', 'csv')
  expect(issues).toEqual([])
  expect(draft('C12,左宗鸡,,1295,', 'csv').issues.length).toBeGreaterThan(0)
  const r = trial(menu, [
    { code: 'C12', choices: ['hot', 'white'], expected: ['egg', 'white'], total: 1295 },
    { code: 'C12', choices: ['egg', 'fried'], expected: ['hot', 'fried'], total: 1445 },
  ])
  expect(r.map((x) => x.amount)).toEqual([1295, 1445])
  expect(r.every((x) => x.content === 'different')).toBe(true)
  expect(trial(menu, [])).toEqual([])
})
it.runIf(process.env.DINEHALO_TEST_PG)(
  'M9-01–05 M11-01–08 PostgreSQL isolation, replay, publication and authorization boundaries',
  async () => {
    let now = Date.parse('2026-12-30T17:00:00Z')
    const { app, provision } = await createCloud(process.env.DINEHALO_TEST_PG!, () => now)
    const store = randomUUID(),
      manager = randomUUID(),
      host = randomUUID()
    await provision(store, manager, host, true)
    const call = async (action: string, input: object = {}, token = host) =>
      (
        await app.inject({
          method: 'POST',
          url: '/api/' + store + '/' + action,
          headers: { authorization: 'Bearer ' + token },
          payload: input,
        })
      ).json()
    try {
      const otherHost = randomUUID(),
        otherManager = randomUUID()
      await provision(randomUUID(), otherManager, otherHost)
      expect((await call('report', {}, otherManager)).ok).toBe(false)
      expect((await call('sync', { generation: 1, events: [] }, otherHost)).ok).toBe(false)
      const events = [
        { seq: 2, id: 'e2', net: 50 },
        { seq: 1, id: 'e1', net: 20 },
      ]
      expect((await call('sync', { generation: 1, events: events.slice(0, 1) })).through).toBe(0)
      expect((await call('sync', { generation: 1, events })).through).toBe(2)
      expect((await call('sync', { generation: 1, events })).through).toBe(2)
      expect((await call('sync', { generation: 1, events: [{ seq: 1, id: 'e1', net: 500 }] })).ok).toBe(
        false,
      )
      expect((await call('report', {}, manager)).net).toBe(70)
      const menu = draft('C12,左宗鸡,General Tso,1295,hot', 'csv').menu
      const publish = { base: 0, menu, reason: 'reviewed', samples: [], approved: true }
      expect((await call('publish', publish)).ok).toBe(false)
      expect((await call('publish', { ...publish, reason: '  ' }, manager)).error).toBe(
        'REASON_REQUIRED',
      )
      expect((await call('publish', { ...publish, approved: false }, manager)).error).toBe(
        'APPROVAL_REQUIRED',
      )
      expect(
        await call('preview', { menu, samples: [{ code: 'missing', choices: [] }] }, manager),
      ).toMatchObject({ error: 'UNAVAILABLE', line: 1, code: 'missing' })
      expect((await call('publish', { ...publish, rollback: 42 }, manager)).error).toBe(
        'ROLLBACK_NOT_FOUND',
      )
      expect((await call('publish', publish, manager)).version).toBe(1)
      const preview = { generation: 1, version: 1 }
      expect((await call('hostPreview', preview, otherHost)).error).toBe('FORBIDDEN')
      expect((await call('hostPreview', { ...preview, version: 2 })).error).toBe('STALE_MENU')
      expect(await call('hostPreview', preview)).toEqual({
        ok: true,
        version: 1,
        products: [{ code: 'C12', zh: '左宗鸡', en: 'General Tso', base: 1295 }],
      })
      expect(await call('publish', publish, manager)).toMatchObject({ error: 'STALE', latest: 1 })
      const due = new Date(now + 1800000).toISOString()
      expect((await call('menu', { due })).open).toBe(false)
      const beat = {
        generation: 1,
        version: 1,
        remaining: {},
        overrides: [],
        paused: false,
        delivery: { zips: ['10001'], minimum: 1295, fee: 300 },
      }
      await call('heartbeat', beat)
      const lines = [{ code: 'C12', choices: ['egg', 'white'] }]
      const request = {
        lines,
        due,
        version: 1,
        total: 1295,
        name: 'Test',
        id: randomUUID(),
        secret: randomUUID(),
        prepaid: true,
      }
      expect((await call('submit', { ...request, total: 1 })).ok).toBe(false)
      expect((await call('quote', { ...request, zip: '10001' })).total).toBe(1595)
      expect((await call('submit', request)).status).toBe('pending')
      expect((await call('submit', request)).status).toBe('pending')
      const ref = { id: request.id, generation: 1 }
      expect((await call('track', { id: request.id, secret: randomUUID() })).ok).toBe(false)
      expect((await call('authorize', ref)).status).toBe('authorized')
      now += 120000
      expect((await call('authorize', ref)).status).toBe('authorized')
      expect((await call('menu', { due })).open).toBe(false)
      expect((await call('submit', { ...request, id: randomUUID() })).ok).toBe(false)
      expect((await call('finish', { ...ref, orderId: 'pos-1', pickup: 101 })).status).toBe('accepted')
      expect((await call('track', { id: request.id, secret: request.secret })).pickup).toBe(101)
      await call('heartbeat', beat)
      const other = { ...request, id: randomUUID() }
      await call('submit', other)
      now += 120000
      expect((await call('authorize', { ...ref, id: other.id })).status).toBe('expired')
      await call('heartbeat', { ...beat, remaining: { 'general-tso': 1 } })
      const fault = { ...request, id: randomUUID() }
      expect((await call('submit', { ...fault, zip: '99999', address: 'Demo', total: 1595 })).ok).toBe(
        false,
      )
      expect(
        (await call('submit', { ...fault, lines: [{ code: 'C12', choices: ['egg', 'invalid'] }] })).ok,
      ).toBe(false)
      expect((await call('submit', fault)).status).toBe('pending')
      expect((await call('submit', { ...request, id: randomUUID() })).ok).toBe(false)
      const test = { ...ref, id: fault.id }
      expect((await call('authorize', test)).status).toBe('authorized')
      expect((await call('captureFault', test)).order.payment).toBe('chargedUnknown')
      expect((await call('refundFault', test)).order.payment).toBe('refundPending')
      for (let i = 0; i < 2; i++)
        expect((await call('refundConfirmed', test)).order.payment).toBe('refunded')
      const cancel = { ...request, id: randomUUID() }
      expect((await call('submit', cancel)).status).toBe('pending')
      expect((await call('reject', { ...ref, id: cancel.id, reason: 'No stock' })).order.payment).toBe(
        'released',
      )
      // M9.4: inventory and event uploads cannot grant or extend an intake lease.
      const pulse = { generation: 1, version: 1, paused: false }
      const inventory = {
        generation: 1,
        version: 1,
        digest: (await call('hostMenu', { generation: 1, version: 1 })).digest,
        remaining: { 'general-tso': 2 },
        overrides: [],
        delivery: beat.delivery,
      }
      expect((await call('inventory', inventory, otherHost)).error).toBe('FORBIDDEN')
      expect((await call('inventory', { ...inventory, digest: 'incorrect' })).error).toBe('DAMAGED')
      expect((await call('inventory', inventory)).open).toBe(false)
      expect((await call('heartbeat', pulse)).open).toBe(true)
      now += 59000
      expect((await call('inventory', { ...inventory, remaining: { 'general-tso': 0 } })).open).toBe(
        true,
      )
      expect((await call('menu', { due })).offers[0].blocked).toBeTruthy()
      expect((await call('quote', request)).ok).toBe(false)
      expect(await call('sync', { generation: 1, events, eventsOnly: true })).toEqual({
        ok: true,
        through: 2,
      })
      now += 1001
      expect((await call('menu', { due })).open).toBe(false)
      expect((await call('inventory', inventory)).open).toBe(false)
      expect((await call('submit', { ...request, id: randomUUID() })).error).toBe('PAUSED')
      expect((await call('heartbeat', pulse)).open).toBe(true)
      await call('inventory', {
        ...inventory,
        overrides: [{ target: 'C12', amount: null, channel: 'web', until: '', reason: 'sold out' }],
      })
      expect((await call('menu', { due })).offers[0].blocked).toBeTruthy()
      await call('inventory', inventory)
      const pending = { ...request, id: randomUUID() }
      const existing = { ...ref, id: pending.id }
      expect((await call('submit', pending)).status).toBe('pending')
      expect((await call('heartbeat', { ...pulse, paused: true })).open).toBe(false)
      expect((await call('inventory', inventory)).open).toBe(false)
      expect((await call('submit', { ...pending, id: randomUUID() })).error).toBe('PAUSED')
      expect((await call('submit', pending)).status).toBe('pending')
      expect((await call('authorize', existing)).status).toBe('authorized')
      const mapping = { ...existing, orderId: 'pos-2', pickup: 102 }
      expect((await call('finish', mapping)).status).toBe('accepted')
      expect((await call('progress', { ...mapping, progress: 'ready' })).status).toBe('ready')
      expect((await call('progress', { ...mapping, progress: 'collected' })).status).toBe('collected')
      expect((await call('progress', { ...mapping, progress: 'ready' })).status).toBe('collected')
      expect((await call('finish', mapping)).status).toBe('collected')
      expect((await call('heartbeat', pulse)).open).toBe(true)
      expect((await call('publish', { ...publish, base: 1 }, manager)).version).toBe(2)
      expect(await call('menu', { due })).toMatchObject({ version: 1, open: true })
      expect((await call('heartbeat', { ...pulse, version: 2 })).error).toBe('INVENTORY_REQUIRED')
      expect(await call('inventory', { ...inventory, version: 2 })).toMatchObject({
        active: 2,
        open: false,
      })
      expect((await call('heartbeat', pulse)).error).toBe('INVENTORY_REQUIRED')
      expect((await call('heartbeat', { ...pulse, version: 2 })).open).toBe(true)
      const replacement = randomUUID()
      expect((await call('rotate', { secret: replacement }, manager)).generation).toBe(2)
      expect((await call('heartbeat', beat)).ok).toBe(false)
      expect((await call('heartbeat', beat, replacement)).ok).toBe(false)
      expect((await call('heartbeat', { ...pulse, generation: 2, version: 2 }, replacement)).error).toBe(
        'INVENTORY_REQUIRED',
      )
      expect((await call('heartbeat', { ...beat, generation: 2, version: 2 }, replacement)).ok).toBe(
        true,
      )
    } finally {
      await app.close()
    }
  },
)
