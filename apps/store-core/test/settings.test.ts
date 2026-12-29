import { demoMenu } from '@dinehalo/pricing'
import { it, expect } from 'vitest'
import { demoManager, type Settings } from '@dinehalo/contracts'
import { app, base, ok, fail, open, state, send, restart, file, close, sql, post } from './harness.ts'
import { initialize } from '../src/platform/database.ts'
import { restoreQualityFixture } from './quality-fixture.ts'
const config = async () => (await state()).settings![0]!
const save = (data: Settings, version = 0) =>
  ({
    ...base(),
    kind: 'settings' as const,
    data,
    version,
    revision: 1,
    reason: '演示变更',
    approvedBy: demoManager,
  }) as const
it('B01 upgrade rollback and retry', async () => {
  restoreQualityFixture()
  sql(
    "DROP TABLE setting_logos; DROP TABLE day_context; DELETE FROM kysely_migration WHERE name='011_quality'; DROP TABLE settings; DELETE FROM kysely_migration WHERE name='010_settings'; CREATE TRIGGER fault BEFORE INSERT ON kysely_migration WHEN NEW.name='010_settings' BEGIN SELECT RAISE(ABORT,'fail'); END",
  )
  await expect(initialize(file)).rejects.toThrow()
  sql('DROP TRIGGER fault')
  await restart()
  expect((await config()).version).toBe(0)
})
it('B02 B03 B08 B09 settings freeze, version race, history, atomic replay', async () => {
  const initial = (await config()).data
  const dayId = (await ok(open())).entityId
  const data = { ...initial, zh: '松庭测试', zone: 'America/Chicago', cutoff: 6 }
  const c = save(data)
  await fail({ ...save(data), reason: '' }, 'REASON_REQUIRED')
  await fail({ ...save(data), approvedBy: undefined } as unknown as typeof c, 'APPROVAL_REQUIRED')
  for (const changes of [
    { zh: ' ' },
    { zone: 'Bad/Zone' },
    { phone: '-------' },
    { logo: 'bad' },
    { hours: '* 30:10-32:20' },
    { special: [{ date: '2026-02-30', hours: '' }] },
    { rules: [{ code: 'D12', group: 'gone', rate: 0 }] },
  ])
    await fail(save({ ...data, ...changes }), 'INVALID_SETTINGS')
  sql("CREATE TRIGGER fault BEFORE UPDATE ON commands BEGIN SELECT RAISE(ABORT,'fail'); END")
  await fail(c, 'INTERNAL')
  expect((await config()).version).toBe(0)
  sql('DROP TRIGGER fault')
  const winner = await ok(c)
  await fail(save(initial), 'VERSION_CONFLICT')
  await restart()
  expect(await ok(c)).toEqual(winner)
  expect((await config()).approvedBy).toBe(demoManager)
  await fail({ ...c, data: initial }, 'COMMAND_MISMATCH')
  expect((await state()).store).toMatchObject({
    zh: data.zh,
    zone: initial.zone,
    cutoff: initial.cutoff,
  })
  await ok(close(dayId))
  await ok(open())
  expect((await state()).store).toMatchObject({ zone: data.zone, cutoff: 6 })
  const race = await Promise.all([post(save(initial, 1)), post(save({ ...data, zh: '另一台' }, 1))])
  expect(race.filter((r) => r.ok)).toHaveLength(1)
  expect(
    (await app.inject('/api/settings/history')).json().rows.map((v: { version: number }) => v.version),
  ).toEqual([2, 1, 0])
})
it('B06 B07 new offers use precise tax while existing lines keep old rates', async () => {
  const initial = (await config()).data
  const dayId = (await ok(open())).entityId
  const first = await ok({
    ...base(),
    kind: 'quick',
    dayId,
    mode: 'toGo',
    code: 'D12',
    revision: 1,
    choices: [],
  })
  const data = {
    ...initial,
    defaultRate: 8875,
    groups: [{ id: 'food', name: '热菜', rate: 8250 }],
    rules: [
      { code: 'D18', group: 'food', rate: 0 },
      { code: 'C12', group: 'exempt', rate: 0 },
    ],
  }
  await ok(save(data))
  const menu = (await state()).menu
  const d = menu.find((o) => o.code === 'D12')!
  expect(d.tax).toBe(887.5)
  expect(menu.find((o) => o.code === 'D18')?.tax).toBe(825)
  expect(menu.find((o) => o.code === 'C12')?.tax).toBe(0)
  const ref = { dayId, orderId: first.entityId, version: 1 }
  const add = { ...ref, kind: 'add' as const, code: 'D12', revision: 1, choices: [] }
  await fail({ ...base(), ...add }, 'MENU_CHANGED')
  const second = await ok({ ...base(), ...add, basis: d.basis! })
  const bill = await ok(send({ ...ref, version: 2 }, first.portionId!, second.portionId!))
  expect((await state()).orders[0]?.portions.map((p) => p.tax)).toEqual([0, 133])
  await ok({ ...base(), ...ref, version: 3, kind: 'cash', checkId: bill.checkId!, tendered: 4000 })
  await ok({ ...close(dayId), carry: [ref.orderId] })
  expect((await state()).days[0]?.report).toMatchObject({ net: 3123, tax: 133 })
})

it('B04 settings remain authoritative across menu activation and stale settings edits', async () => {
  const data = {
    ...(await config()).data,
    zone: 'UTC',
    cutoff: 7,
    defaultRate: 8875,
    rules: [{ code: 'T01', group: 'fixed', rate: 5125 }],
    special: [-1, 0, 1].map((i) => ({
      date: new Date(Date.now() + i * 86400000).toISOString().slice(0, 10),
      hours: '',
    })),
  }
  await ok(save(data))
  const menu = demoMenu()
  for (const revision of [1, 2]) {
    await ok({ ...base(), approvedBy: demoManager, reason: '演示', kind: 'activate', menu, revision })
    const s = await state()
    expect(s.store).toMatchObject({ zone: 'UTC', cutoff: 7 })
    expect(s.menu.find((p) => p.code === 'T01')).toMatchObject({ tax: 512.5, blocked: '非营业时间' })
    expect((await config()).version).toBe(1)
  }
  await fail(save(data, 1), 'MENU_CHANGED')
})
