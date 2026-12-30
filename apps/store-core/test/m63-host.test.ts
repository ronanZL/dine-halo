import { it, expect } from 'vitest'
import { startPrinting } from '../src/platform/printing.ts'
it('P02 P04 claimed once, unknown exception recorded before next job', async () => {
  const events: string[] = []
  const stop = startPrinting(
    async () => {
      events.push('claim')
      return { id: 'x', body: JSON.stringify({ title: 'test' }) }
    },
    async () => {
      events.push('send')
      throw Error('broken')
    },
    async (id, outcome) => {
      events.push(id + outcome)
    },
  )
  await expect.poll(() => events.length).toBeGreaterThanOrEqual(3)
  await stop()
  expect(events.slice(0, 3)).toEqual(['claim', 'send', 'xunknown'])
})
