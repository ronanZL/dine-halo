import { mkdirSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { openSimulation } from '../src/platform/simulation.ts'

function fresh() {
  const root = fileURLToPath(new URL('../../../.local/test/', import.meta.url))
  mkdirSync(root, { recursive: true })
  const dir = join(mkdtempSync(join(root, 'channel-')), 'm7')
  mkdirSync(dir)
  return join(dir, 'store.sqlite')
}
const charge = { operationId: 'operation1', deviceId: 'reader1', currency: 'USD', amount: 740 }

it('S02 F01 F03 restarts with a durable provider result and refuses to overwrite it', () => {
  const path = fresh()
  const first = openSimulation(path)
  try {
    expect(first.send(charge, 'late')).toEqual({ status: 'timeout' })
  } finally {
    first.close()
  }
  const second = openSimulation(path)
  try {
    const paid = { ...charge, status: 'succeeded' }
    expect(second.query(charge.operationId)).toEqual(paid)
    expect(second.send(charge, 'decline')).toEqual(paid)
    expect(second.resolve(charge.operationId, 'notApplied')).toBe(false)
    expect(second.query(charge.operationId)).toEqual(paid)
  } finally {
    second.close()
  }
})

it('S02 F02 F10 separates an unknown outcome from an invisible successful charge', () => {
  const lab = openSimulation(fresh())
  try {
    expect(lab.query('unknown')).toEqual({ status: 'notFound' })
    expect(lab.resolve('unknown', 'succeeded')).toBe(false)
    expect(lab.send(charge, 'lost')).toEqual({ status: 'timeout' })
    expect(lab.query(charge.operationId)).toEqual({ status: 'notFound' })
    expect(lab.resolve(charge.operationId, 'notApplied')).toBe(false)
    expect(lab.resolve(charge.operationId, 'succeeded')).toBe(true)
    expect(lab.query(charge.operationId)).toEqual({ ...charge, status: 'succeeded' })
    const tip = { ...charge, operationId: 'tip', amount: -200 }
    expect(lab.send(tip, 'timeout')).toEqual({ status: 'timeout' })
    expect(lab.query('tip')).toEqual({ status: 'pending' })
    expect(lab.resolve('tip', 'notApplied')).toBe(true)
    expect(lab.query('tip')).toEqual({ ...tip, status: 'notApplied' })
    const zero = { ...charge, operationId: 'zero', amount: 0 }
    expect(lab.send(zero, 'success')).toEqual({ ...zero, status: 'succeeded' })
    const refund = { ...charge, operationId: 'refund' }
    expect(lab.send(refund, 'decline')).toEqual({ ...refund, status: 'notApplied' })
  } finally {
    lab.close()
  }
})

it('S01 rejects switching between ordinary and simulated databases in either direction', async () => {
  const { createServer } = await import('../src/server.ts')
  const dbPath = fresh()
  const lab = { dbPath, store: true, simulation: true }
  await expect(createServer({ ...lab, store: false })).rejects.toThrow()
  await expect(createServer({ ...lab, dbPath: dbPath + '.other' })).rejects.toThrow()
  const store = await createServer({ dbPath, store: true })
  await store.close()
  await expect(createServer(lab)).rejects.toThrow()
  const options = { ...lab, dbPath: fresh() }
  for (let i = 0; i < 2; i++) {
    const testStore = await createServer(options)
    try {
      expect((await testStore.inject('/api/health')).json().ok).toBe(true)
      expect((await testStore.inject('/api/state')).statusCode).not.toBe(200)
    } finally {
      await testStore.close()
    }
  }
  await expect(createServer({ ...options, simulation: false })).rejects.toThrow()
  await expect(createServer({ dbPath: options.dbPath })).rejects.toThrow()
}, 30000)
