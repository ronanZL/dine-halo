import { it, expect } from 'vitest'
import { compile, demoMenu } from '../src/index.ts'
it('R04 evaluate each slot before accepting presets or selling', () => {
  const m = demoMenu()
  m.products[1]!.modifiers = [
    {
      name: 'Sauce',
      min: 2,
      max: 2,
      minKinds: 2,
      maxKinds: 2,
      perItem: 1,
      defaults: ['a', 'b'],
      options: ['a', 'b'].map((id) => ({ id, zh: id, en: id, extra: 0 })),
    },
  ]
  const get = (slots: number[]) =>
    compile(
      m,
      new Date().toISOString(),
      'store',
      slots.map((i) => ({
        target: 'D12:g0s' + i + '-a',
        channel: 'store',
        minutes: 0,
        amount: null,
        until: '',
        reason: 'test',
      })),
    )[1]!
  expect(get([0]).blocked).toBe('')
  expect(get([0]).groups[0]?.defaultId).toBeUndefined()
  expect(get([0, 1]).blocked).toContain('Sauce')
  expect(get([]).groups[0]?.defaultId).toBe('g0s0-a')
})
