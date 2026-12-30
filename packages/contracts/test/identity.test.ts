import { expect, it } from 'vitest'
import { Value } from 'typebox/value'
import { PinLoginSchema } from '../src/index.ts'

it('D01: PIN login carries no caller-supplied role, device or demo actor', () => {
  for (const pin of ['0358', '035829']) {
    expect(Value.Check(PinLoginSchema, { pin })).toBe(true)
    for (const key of ['actor', 'terminal', 'role', 'approvedBy', 'deviceId']) {
      expect(Value.Check(PinLoginSchema, { pin, [key]: 'Demo Chen' })).toBe(false)
    }
  }
  for (const pin of [1234, null, '', '123', '12345', '1234567', '１２３４', '0358\n']) {
    expect(Value.Check(PinLoginSchema, { pin })).toBe(false)
  }
})
