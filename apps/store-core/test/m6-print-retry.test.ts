import { expect, it } from 'vitest'
import { decidePrintRetry } from '../src/modules/kitchen/print-retry.ts'

const failed = {
  kind: 'production',
  committedAt: 0,
  outcome: 'unsent',
  firstFailureAt: 1_000,
  lastSlot: 0,
  started: false,
  obsolete: false,
  delivered: false,
  earlierUnresolved: false,
} as const

it('P03 schedules from first failure, consuming each retry slot only once', () => {
  expect(decidePrintRetry(failed, 5_999)).toEqual({ action: 'wait', until: 6_000 })
  expect(decidePrintRetry(failed, 6_000)).toEqual({ action: 'retry', slot: 1 })
  const second = { ...failed, lastSlot: 1 } as const
  expect(decidePrintRetry(second, 6_001)).toEqual({ action: 'wait', until: 16_000 })
  expect(decidePrintRetry(second, 16_000)).toEqual({ action: 'retry', slot: 2 })
  expect(decidePrintRetry({ ...failed, lastSlot: 2 }, 31_000)).toEqual({ action: 'retry', slot: 3 })
  expect(decidePrintRetry({ ...failed, lastSlot: 3 }, 31_001)).toEqual({
    action: 'stop',
    reason: 'exhausted',
  })
})

it('P03 coalesces missed slots and never extends the lifetime after a late failure', () => {
  expect(decidePrintRetry(failed, 119_999)).toEqual({ action: 'retry', slot: 3 })
  const late = { ...failed, firstFailureAt: 115_000 }
  expect(decidePrintRetry(late, 120_000)).toEqual({ action: 'stop', reason: 'expired' })
  expect(decidePrintRetry({ ...late, kind: 'change' }, 120_001)).toEqual({
    action: 'stop',
    reason: 'expired',
  })
})

it('P04 uncertain outcomes still require verification after expiry; submission never retries', () => {
  expect(decidePrintRetry({ ...failed, outcome: 'unknown' }, 121_000)).toEqual({ action: 'verify' })
  expect(decidePrintRetry({ ...failed, outcome: 'submitted' }, 6_000)).toEqual({
    action: 'stop',
    reason: 'submitted',
  })
})

it.each(['started', 'obsolete', 'delivered'] as const)('P06 suppresses production when %s', (reason) => {
  expect(decidePrintRetry({ ...failed, [reason]: true }, 6_000)).toEqual({ action: 'stop', reason })
})

it('P06–P07 a current change can still notify a busy station after the previous ticket is resolved', () => {
  const change = { ...failed, kind: 'change', started: true } as const
  expect(decidePrintRetry({ ...change, earlierUnresolved: true }, 6_000)).toEqual({ action: 'blocked' })
  expect(decidePrintRetry(change, 16_000)).toEqual({ action: 'retry', slot: 2 })
  expect(decidePrintRetry({ ...change, obsolete: true }, 16_000)).toEqual({
    action: 'stop',
    reason: 'obsolete',
  })
})
