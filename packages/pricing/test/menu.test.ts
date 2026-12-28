import { expect, it } from 'vitest'
import {
  allocate,
  discounted,
  price,
  windowMatches,
  compile,
  validateMenu,
  demoMenu,
} from '../src/index.ts'
const menu = demoMenu()
const at = '2026-12-25T19:58:00Z'
it('A03 A11 A26 prices separate positions and rejects forged choices', () => {
  const f = compile(menu, at, 'store', []).find((o) => o.code === 'F2')!
  expect(price(f, ['1-chicken', '1-plain', '2-chicken', '2-hot'], 0).total).toBe(3600)
  expect(price(f, ['1-chicken', '1-plain', '2-beef', '2-hot'], 0).total).toBe(3400)
  expect(() => price(f, ['1-chicken', '1-plain', '2-beef', '1-hot'], 0)).toThrow()
})
it('A05 A06 rejects channel overlaps until resolved', () => {
  const m = structuredClone(menu)
  const d = m.products.find((p) => p.code === 'D12')!
  d.lunch = 1395
  d.web = 1595
  expect(validateMenu(m)).not.toEqual([])
  d.cross = 1445
  expect(validateMenu(m)).toEqual([])
  expect(compile(m, at, 'web', []).find((o) => o.code === 'D12')?.base).toBe(1445)
})
it('A07 midnight, DST and exclusive end', () => {
  const zone = 'America/New_York'
  expect(windowMatches('5 22:00-02:00', '2026-12-26T06:59Z', zone)).toBe(true)
  expect(windowMatches('5 22:00-02:00', '2026-12-26T07:00Z', zone)).toBe(false)
  for (const t of ['05:30', '06:30'])
    expect(windowMatches('* 01:00-02:00', '2026-11-01T' + t + 'Z', zone)).toBe(true)
  expect(windowMatches('* 02:00-03:00', '2026-03-08T07:00Z', zone)).toBe(false)
})
it('A21 A22 computes integer proportional shares and tax', () => {
  const c = compile(menu, at, 'store', []).find((o) => o.code === 'C12')!
  expect(discounted(price(c, ['egg', 'white'], 825), { mode: 'percent', value: 1000 })).toMatchObject({
    discount: 130,
    tax: 96,
    total: 1261,
  })
  expect(allocate([1295, 1445], 200)).toEqual([95, 105])
  expect(allocate([100, 100], 1)).toEqual([1, 0])
  expect(() => allocate([100], 101)).toThrow()
})
it('A04 A05 validates static groups and 11 following items with 1 explicit exception', () => {
  const m = demoMenu()
  const lunch = m.products[0]!
  for (let i = 0; i < 10; i++) m.products.push({ ...lunch, id: 'lunch' + i, code: 'L' + i })
  m.fried = 200
  const items = compile(m, at, 'store', []).filter((o) => o.groups[1]?.id === 'rice')
  expect(items.filter((o) => o.groups[1]?.options[1]?.extra === 200)).toHaveLength(11)
  expect(items.find((o) => o.code === 'C15')?.groups[1]?.options[1]?.extra).toBe(0)
  lunch.soups = ['egg']
  lunch.hidden = ['egg']
  expect(validateMenu(m).join()).toContain('网页')
  lunch.soups = []
  expect(validateMenu(m).join()).toContain('必选汤')
})
it('A03 A05 configurable quantity bounds, defaults and optional choices', () => {
  const m = demoMenu()
  const d = m.products[1]!
  d.modifiers = [
    {
      name: '做法',
      min: 1,
      max: 2,
      perItem: 1,
      minKinds: 1,
      maxKinds: 2,
      defaults: [],
      options: [
        { id: 'light', zh: '少盐', en: 'Light salt', extra: 0 },
        { id: 'extra', zh: '加酱', en: 'Extra sauce', extra: 50 },
      ],
    },
  ]
  expect(validateMenu(m)).toEqual([])
  const o = compile(m, at, 'store', [])[1]!
  expect(price(o, ['g0s0-light', 'g0s1-none'], 0).total).toBe(1495)
  expect(() => price(o, ['g0s0-light', 'g0s1-light'], 0)).toThrow()
  expect(price(o, ['g0s0-light', 'g0s1-extra'], 0).total).toBe(1545)
  d.modifiers[0]!.defaults = ['light', 'light']
  expect(validateMenu(m)).not.toEqual([])
})
