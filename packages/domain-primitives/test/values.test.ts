import { it, expect } from 'vitest'
import { businessDate, cents, quantity } from '../src/index.ts'
it('freezes the local trading date across midnight and DST', () => {
  const at = (s: string) => businessDate(new Date(s), 'America/New_York', 4)
  expect(at('2026-03-08T07:30Z')).toBe('2026-03-07')
  expect(at('2026-03-08T08:00Z')).toBe('2026-03-08')
  expect(at('2026-11-01T05:30Z')).toBe('2026-10-31')
  expect(at('2026-11-01T06:30Z')).toBe('2026-10-31')
})
it('rejects fractional, negative and unsafe values', () => {
  for (const n of [0.1, -1, NaN, 2 ** 53]) expect(() => cents(n)).toThrow()
  expect(() => quantity(0)).toThrow()
})
