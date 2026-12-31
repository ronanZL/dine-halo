import { it, expect } from 'vitest'
import { parseUSD, keyAmount, approvalNeeded } from '../src/m8-money.ts'
it('uses integer cents for keypad and physical keyboard input', () => {
  expect(parseUSD('12.09')).toBe(1209)
  expect(parseUSD('.5')).toBe(50)
  expect(parseUSD('9999999.99')).toBe(999999999)
  expect(parseUSD('-1.10', true)).toBe(-110)
  for (const value of ['', '.', '-4', '1e2', '3.001', '10000000', '+1'])
    expect(parseUSD(value)).toBeUndefined()
  expect(keyAmount('0.25', '8')).toBe('0.25')
  expect(keyAmount('0', '.')).toBe('0.')
  expect(keyAmount('1.3', '⌫')).toBe('1.')
  expect(keyAmount('', '.')).toBe('0.')
  expect(keyAmount('12.3', '清空')).toBe('')
})
it('approval boundary applies to cashier expenses over $50 and all transfers and reversals', () => {
  expect(approvalNeeded('expense', 5000)).toBe(false)
  expect(approvalNeeded('packaging', 5001)).toBe(true)
  expect(approvalNeeded('expense', 5001)).toBe(true)
  expect(approvalNeeded('transfer', 1)).toBe(true)
  expect(approvalNeeded('reverse', 0)).toBe(true)
})
