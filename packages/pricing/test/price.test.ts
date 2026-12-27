import { it, expect } from 'vitest'
import { price, type Offer } from '../src/index.ts'
const option = (id: string, extra = 0) => ({ id, zh: id, en: id, extra })
const offer: Offer = {
  code: 'C12',
  zh: '套餐',
  en: 'Lunch',
  base: 1295,
  revision: 1,
  groups: [
    { id: 'soup', zh: '汤', options: [option('egg'), option('hot')] },
    { id: 'rice', zh: '饭', defaultId: 'white', options: [option('white'), option('fried', 150)] },
  ],
}
it('prices each portion separately', () => {
  const a = price(offer, ['egg', 'white'], 0)
  const b = price(offer, ['fried', 'hot'], 0)
  expect([a.total, b.total, b.extra, a.total + b.total]).toEqual([1295, 1445, 150, 2740])
})
for (const choices of [
  ['white'],
  ['egg'],
  ['egg', 'hot', 'white'],
  ['egg', 'egg', 'white'],
  ['egg', 'other'],
  ['white', 'egg', 'other'],
])
  it('rejects ' + choices.join('/'), () => expect(() => price(offer, choices, 0)).toThrow())
it('rounds exact half cents up without floating point multiplication', () => {
  expect(price({ ...offer, base: 5 }, ['egg', 'white'], 1000).tax).toBe(1)
  expect(price({ ...offer, base: 5 }, ['egg', 'white'], 999).tax).toBe(0)
})
