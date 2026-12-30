import { it, expect } from 'vitest'
import { Value } from 'typebox/value'
import { IdentitySchema, EmployeeCommandSchema, CommandSchema } from '../src/index.ts'

it('I07 keeps employee and legacy operators separate even for matching business fields', () => {
  const command = { commandId: 'c', kind: 'openDay', terminal: 'POS-1' }
  for (const actor of ['Demo Chen', undefined]) {
    expect(Value.Check(CommandSchema, { ...command, actor })).toBe(true)
    expect(Value.Check(EmployeeCommandSchema, { ...command, actor })).toBe(false)
  }
  const bound = { ...command, actor: 'employee-42' }
  expect(Value.Check(CommandSchema, bound)).toBe(false)
  expect(Value.Check(EmployeeCommandSchema, bound)).toBe(true)
})

it('M5.0: only accepts the current request version and no client identity or approval', () => {
  const request = { v: 1, action: 'login', pin: '0847' }
  expect(Value.Check(IdentitySchema, request)).toBe(true)
  for (const patch of [
    { v: 0 },
    { v: undefined },
    { pin: 847 },
    { actor: 'Demo Chen' },
    { role: 'manager' },
    { terminal: 'POS-1' },
    { approvedBy: 'Demo Chen' },
  ]) {
    expect(Value.Check(IdentitySchema, { ...request, ...patch })).toBe(false)
  }
})
