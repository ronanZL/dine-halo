import { expect, it } from 'vitest'
import { validKitchenRequest } from '../src/index.ts'
it('P04 K04 rejects missing version, injected authorizations and printer addresses', () => {
  const input = { action: 'work', workId: 'w', step: 'ack', version: 1, commandId: 'c' }
  expect(validKitchenRequest(input)).toBe(true)
  expect(validKitchenRequest({ ...input, actor: 'x' })).toBe(false)
  expect(validKitchenRequest({ ...input, version: -1 })).toBe(false)
  expect(
    validKitchenRequest({ action: 'testPrint', commandId: 't', printer: 'P1', address: 'external' }),
  ).toBe(false)
})
