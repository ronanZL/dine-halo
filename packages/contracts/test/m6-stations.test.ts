import { expect, it } from 'vitest'
import { Value } from 'typebox/value'
import { IdentitySchema } from '../src/identity.ts'

const admin = { v: 1, name: 'Lee', reason: 'assignment', adminPin: '0358' }
const commands = [
  { ...admin, action: 'create', temporary: false, newPin: '4582', confirm: '4582' },
  { ...admin, action: 'update', employeeId: 'lee' },
]
it.each(commands)('A03 $action accepts station grants only for kitchen staff', (command) => {
  const kitchen = { ...command, role: 'kitchen' }
  expect(Value.Check(IdentitySchema, { ...kitchen, stations: ['汤档', 'wok-1'] })).toBe(true)
  expect(Value.Check(IdentitySchema, kitchen)).toBe(false)
  for (const stations of [
    [],
    [''],
    [' '],
    [' X'],
    ['X '],
    ['X\n'],
    ['X', 'X'],
    ['X'.repeat(49)],
    Array.from({ length: 33 }, (_, i) => String(i)),
  ]) {
    expect(Value.Check(IdentitySchema, { ...kitchen, stations })).toBe(false)
  }
  for (const role of ['expo', 'server', 'cashier', 'manager']) {
    expect(Value.Check(IdentitySchema, { ...command, role })).toBe(true)
    expect(Value.Check(IdentitySchema, { ...command, role, stations: ['wok'] })).toBe(false)
  }
})
