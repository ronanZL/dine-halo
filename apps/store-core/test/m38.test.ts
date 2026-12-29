import { it, expect } from 'vitest'
import { demoManager, type Settings } from '@dinehalo/contracts'
import { demoMenu } from '@dinehalo/pricing'
import { base, ok, fail, open, send, state, app, sql, restart, file, close } from './harness.ts'
import { initialize } from '../src/platform/database.ts'
import { restoreQualityFixture } from './quality-fixture.ts'
const auth = { approvedBy: demoManager, reason: '核对' } as const
const activate = async (menu = demoMenu()) =>
  ok({ ...base(), ...auth, kind: 'activate', menu, revision: (await state()).catalog.revision })
async function configure(patch: Partial<Settings>) {
  const s = await state(),
    v = s.settings![0]!
  return ok({
    ...base(),
    ...auth,
    kind: 'settings',
    version: v.version,
    revision: s.catalog.revision,
    data: { ...v.data, ...patch },
  })
}
async function quick(dayId: string, code = 'D12', choices: string[] = []) {
  const o = (await state()).menu.find((v) => v.code === code)!
  const r = await ok({
    ...base(),
    kind: 'quick',
    mode: 'toGo',
    dayId,
    code,
    choices,
    revision: o.revision,
    ...(o.basis ? { basis: o.basis } : {}),
  })
  return { ref: { dayId, orderId: r.entityId, version: 1 }, id: r.portionId! }
}
it('R01 R05 stable assignment and rollback', async () => {
  const m = demoMenu()
  await activate(m)
  await configure({ defaultRate: 8875, rules: [{ code: 'T01', group: 'exempt', rate: 0 }] })
  const old = (await state()).settings![0]!.data
  const tea = m.products.find((p) => p.code === 'T01')!
  tea.code = 'T02'
  await activate(m)
  const plus = {
    ...m,
    products: [...m.products, { ...tea, code: 'T01', id: 'new', base: 1000, pool: 'fresh' }],
  }
  await activate(plus)
  await configure({ rules: [] })
  await configure(old)
  const s = await state()
  expect(s.menu.find((p) => p.code === 'T02')?.tax).toBe(0)
  expect(s.menu.find((p) => p.code === 'T01')?.tax).toBe(887.5)
  await activate(m)
  expect((await state()).stock.some((x) => x.code === 'T01')).toBe(false)
})
it('R02 current lunch window governs batch and fire', async () => {
  const m = demoMenu()
  m.lunchHours = '* 00:00-24:00'
  await activate(m)
  const dayId = (await ok(open())).entityId
  const { ref, id } = await quick(dayId, 'C12', ['egg', 'white'])
  const h = Number(
    new Intl.DateTimeFormat('en', { timeZone: m.zone, hour: 'numeric', hourCycle: 'h23' }).format(
      new Date(),
    ),
  )
  await configure({ lunchHours: h < 12 ? '* 18:00-19:00' : '* 03:00-04:00' })
  await fail(send(ref, id), 'LATE')
  await ok({ ...base(), ...ref, kind: 'holdPortion', portionId: id })
  const fire = { ...base(), ...ref, kind: 'firePortion' as const, version: 2, portionId: id }
  await fail(fire, 'LATE')
  expect((await state()).tasks).toHaveLength(0)
  await configure({ lunchHours: m.lunchHours })
  await ok({ ...fire, ...base() })
  expect((await state()).orders[0]?.check?.due).toBe(1295)
})
it('R03 unrelated changes do not lock service changes but tax changes do', async () => {
  await activate()
  const dayId = (await ok(open())).entityId
  const { ref } = await quick(dayId)
  await configure({ zh: '新店名' })
  await ok({ ...base(), ...ref, kind: 'changeMode', mode: 'eatIn' })
  await configure({ defaultRate: 8500 })
  await fail({ ...base(), ...ref, version: 2, kind: 'changeMode', mode: 'toGo' }, 'MENU_CHANGED')
})
it('R07 unfinished draft survives restart without activation', async () => {
  const m = demoMenu()
  m.products[0]!.code = ''
  m.products[0]!.pool = ''
  await ok({ ...base(), ...auth, kind: 'saveMenu', revision: 1, draftVersion: 0, menu: m })
  await restart()
  expect((await state()).catalog.draft?.menu).toEqual(m)
  await fail({ ...base(), ...auth, kind: 'activate', revision: 1, draftVersion: 1, menu: m }, 'INVALID')
})
it('R08 day context survives zone change', async () => {
  const day = (await ok(open())).entityId
  await configure({ zone: 'America/Los_Angeles', cutoff: 6 })
  await ok(close(day))
  await ok(open())
  expect((await state()).days).toMatchObject([
    { zone: 'America/Los_Angeles', cutoff: 6 },
    { zone: 'America/New_York', cutoff: 4 },
  ])
})
it('R10 history loads separately and deduplicates logo', async () => {
  const logo = 'data:image/png;base64,iVBORw0KGgo' + 'A'.repeat(1000)
  for (let i = 0; i < 100; i++) await configure({ logo, city: 'City' + i })
  const s = await state()
  expect(s.settings).toHaveLength(1)
  expect(s.settings![0]!.data.logo).toBe(logo)
  const h = (await app.inject('/api/settings/history')).json()
  expect(h.rows).toHaveLength(101)
  expect(Object.values(h.logos)).toEqual([logo])
}, 30000)
it('R11 upgrade failure rolls back and retry preserves tax assignment', async () => {
  await activate()
  await configure({ rules: [{ code: 'T01', group: 'exempt', rate: 0 }] })
  restoreQualityFixture()
  sql(
    "DROP TABLE day_context;DROP TABLE setting_logos;DELETE FROM kysely_migration WHERE name='011_quality';UPDATE settings SET body=json_remove(body,'$.rules[0].productId');CREATE TRIGGER fault BEFORE INSERT ON kysely_migration WHEN NEW.name='011_quality' BEGIN SELECT RAISE(ABORT,'fail'); END",
  )
  await expect(initialize(file)).rejects.toThrow()
  sql('DROP TRIGGER fault')
  await restart()
  expect((await state()).settings![0]!.data.rules[0]).toMatchObject({ productId: 'pine-T01' })
})

it('R11 ambiguous old tax code requires a manager to reassign by ID', async () => {
  const m = demoMenu()
  await activate(m)
  const rules = [{ code: 'T01', group: 'exempt', rate: 0 }]
  await configure({ defaultRate: 8875, rules })
  const tea = m.products.find((p) => p.code === 'T01')!
  tea.code = 'T02'
  await activate(m)
  m.products.push({ ...tea, id: 'replacement', code: 'T01', pool: 'fresh' })
  await activate(m)
  restoreQualityFixture()
  sql(
    "DROP TABLE day_context;DROP TABLE setting_logos;DELETE FROM kysely_migration WHERE name='011_quality';UPDATE settings SET body=json_remove(body,'$.rules[0].productId')",
  )
  await restart()
  const s = await state()
  const current = s.settings![0]!
  expect(current.data.rules[0]?.productId).toBe('')
  expect(s.menu.find((p) => p.code === 'T01')?.tax).toBe(887.5)
  await fail(
    {
      ...base(),
      ...auth,
      kind: 'settings',
      version: current.version,
      revision: s.catalog.revision,
      data: { ...current.data, rules },
    },
    'INVALID_SETTINGS',
  )
  await configure({ rules: [{ ...rules[0]!, productId: 'replacement' }] })
  expect((await state()).menu.find((p) => p.code === 'T01')?.tax).toBe(0)
})
