import type { TicketBody } from '../modules/kitchen/index.ts'
export type Outcome = 'submitted' | 'unknown' | 'unsent'
export function startPrinting(
  claim: () => Promise<{ id: string; body: string } | null>,
  send: (body: TicketBody) => Promise<{ outcome: Outcome; detail: string }>,
  finish: (id: string, outcome: Outcome, detail: string) => Promise<unknown>,
) {
  let closed = false,
    timer: ReturnType<typeof setTimeout> | undefined,
    active: Promise<void> | undefined
  async function tick() {
    let wait = 1000
    try {
      const job = await claim()
      if (!job) return
      let result: { outcome: Outcome; detail: string }
      try {
        result = await send(JSON.parse(job.body) as TicketBody)
      } catch {
        result = { outcome: 'unknown', detail: 'adapter interrupted' }
      }
      await finish(job.id, result.outcome, result.detail)
      wait = 20
    } catch {
      // Never send a second time if the acknowledgement could not be committed.
      wait = 3000
    } finally {
      if (!closed) schedule(wait)
    }
  }
  function schedule(ms: number) {
    timer = setTimeout(() => {
      active = tick()
    }, ms)
    timer.unref()
  }
  schedule(100)
  return async () => {
    closed = true
    clearTimeout(timer)
    await active
  }
}
