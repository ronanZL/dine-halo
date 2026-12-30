import { expect, it } from 'vitest'
import { validKitchenRequest, mayInitiateCommand } from '../src/index.ts'

it('A03 rejects forged scope and malformed review commands', () => {
  const review = { action: 'review', commandId: 'cmd', taskId: 'task', reason: 'confirmed' }
  expect(validKitchenRequest(review)).toBe(true)
  for (const input of [
    { ...review, reason: '  ' },
    { ...review, actor: 'boss' },
    { action: 'scope', station: '' },
    { action: 'scope', role: 'expo' },
  ])
    expect(validKitchenRequest(input)).toBe(false)
  for (const role of ['kitchen', 'expo'] as const) {
    expect(mayInitiateCommand(role, 'cash')).toBe(false)
    expect(mayInitiateCommand(role, 'send')).toBe(false)
  }
})
