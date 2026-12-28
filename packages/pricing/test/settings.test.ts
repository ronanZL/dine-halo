import { expect, it } from 'vitest'
import { inService, taxCents, demoMenu, type Settings, compile } from '../src/index.ts'
it('B04 hours, overnight, closures and channel overrides', () => {
  const menu = demoMenu()
  const s = {
    ...menu,
    groups: [],
    rules: [],
    defaultRate: 8875,
    hours: '1 09:00-11:00,1 19:00-02:00',
    special: [
      { date: '2026-12-30', hours: '' },
      { date: '2026-12-31', hours: '10:00-11:00' },
    ],
  } as unknown as Settings
  const open = (time: string) => inService(s, 'UTC', '2026-12-' + time + 'Z')
  expect(
    ['28T09:30', '28T11:00', '29T01:30', '29T02:00', '30T10:00', '31T10:00', '31T11:00'].map(open),
  ).toEqual([true, false, true, false, false, true, false])
  expect(compile({ ...menu, zone: 'UTC' }, '2026-12-30T10:00Z', 'web', [], 3, {}, s)[1]?.blocked).toBe(
    '非营业时间',
  )
  expect(taxCents(1000, 887.5)).toBe(89)
  expect(taxCents(5, 1000)).toBe(1)
})
