import { expect, it } from 'vitest'
import { validKitchenRequest } from '../src/index.ts'
it('B02 rejects malformed devices, rule identities and configuration claims', () => {
  const config = { stations: [], rules: [], printers: [], autoReceipt: true }
  const input = { action: 'publish', version: 0, commandId: 'cmd', config }
  expect(validKitchenRequest(input)).toBe(true)
  expect(
    validKitchenRequest({
      action: 'packOrder',
      commandId: 'cmd',
      orderId: 'order1',
      version: 2,
    }),
  ).toBe(true)
  expect(validKitchenRequest({ action: 'packOrder', commandId: 'cmd', orderId: 'order1' })).toBe(false)
  expect(validKitchenRequest({ ...input, actor: 'owner' })).toBe(false)
  expect(validKitchenRequest({ ...input, config: { ...config, printers: [{ id: 'x' }] } })).toBe(false)
  expect(
    validKitchenRequest({
      ...input,
      config: { ...config, rules: [{ id: 'r', category: 'food', station: 'a', productId: 'x' }] },
    }),
  ).toBe(false)
})
