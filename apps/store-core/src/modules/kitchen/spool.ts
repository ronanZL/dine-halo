import { sql } from 'kysely'
import type { Schema, Tx } from '../../platform/schema.ts'
import type { TicketBody } from './jobs.ts'
import { decidePrintRetry } from './print-retry.ts'

type Job = Schema['kitchen_jobs']
type Outcome = 'submitted' | 'unsent' | 'unknown'

async function transition(
  tx: Tx,
  job: Job,
  status: Job['status'],
  detail: string,
  at: number,
  slot = job.slot,
) {
  const first_failure = status === 'unsent' ? (job.first_failure ?? at) : job.first_failure
  const updated = await tx
    .updateTable('kitchen_jobs')
    .set({ status, detail, slot, first_failure, version: job.version + 1 })
    .where('id', '=', job.id)
    .where('version', '=', job.version)
    .where('status', '=', job.status)
    .returningAll()
    .executeTakeFirstOrThrow()
  await tx.insertInto('kitchen_attempts').values({ job_id: job.id, at, event: status, detail }).execute()
  return updated
}

export async function recoverSending(tx: Tx) {
  const now = Date.now()
  const pending = await tx
    .selectFrom('kitchen_jobs')
    .selectAll()
    .where('status', '=', 'sending')
    .execute()
  for (const job of pending) await transition(tx, job, 'unknown', 'interrupted', now)
}

export async function finishJob(tx: Tx, id: string, outcome: Outcome, detail: string, now: number) {
  const current = await tx
    .selectFrom('kitchen_jobs')
    .selectAll()
    .where('id', '=', id)
    .where('status', '=', 'sending')
    .executeTakeFirst()
  if (current) await transition(tx, current, outcome, detail, now)
}

// A scan sees earlier unresolved siblings even if the wall clock has moved backwards.
export async function claimJob(tx: Tx, now: number): Promise<Job | null> {
  const queue = await tx
    .selectFrom('kitchen_jobs as j')
    .leftJoin('kitchen_work as w', 'w.id', 'j.work_id')
    .leftJoin('kitchen_handoffs as h', 'h.order_id', 'w.order_id')
    .leftJoin('pickups as p', 'p.order_id', 'w.order_id')
    .selectAll('j')
    .select(['w.active', 'w.progress', 'w.notice', 'w.portion_id', 'h.at as delivered', 'p.collected'])
    .where('j.status', 'in', ['pending', 'unsent', 'unknown', 'sending'])
    .orderBy(sql<number>`j.rowid`)
    .execute()
  const outstanding = new Set<string>()
  for (const job of queue) {
    const body = JSON.parse(job.body) as TicketBody
    const key = JSON.stringify([
      job.printer,
      job.portion_id ?? body.portionId ?? body.receiptId ?? job.id,
    ])
    if (job.status === 'unknown' || job.status === 'sending') {
      outstanding.add(key)
      continue
    }
    const copy = !!job.original && body.title.includes('COPY ONLY')
    const started =
      !copy && (job.progress === 'started' || job.progress === 'completed' || job.progress === 'stopped')
    const obsolete =
      !copy &&
      ((job.kind === 'production' && (!job.active || !!job.notice)) ||
        (job.kind === 'change' && !job.notice))
    const delivered = !copy && (job.delivered !== null || job.collected !== null)
    const blocked = outstanding.has(key)
    const decision = decidePrintRetry(
      {
        kind: job.kind === 'production' ? 'production' : 'change',
        outcome: 'unsent',
        committedAt: job.created,
        firstFailureAt: job.first_failure ?? now,
        lastSlot: job.slot as 0 | 1 | 2 | 3,
        started,
        obsolete,
        delivered,
        earlierUnresolved: blocked,
      },
      now,
    )
    if (decision.action === 'stop' && decision.reason !== 'exhausted') {
      await transition(
        tx,
        job,
        decision.reason === 'expired' ? 'expired' : 'stopped',
        decision.reason,
        now,
      )
      continue
    }
    outstanding.add(key)
    if (blocked) {
      if (job.detail !== 'blocked' && job.status === 'pending')
        await transition(tx, job, 'pending', 'blocked', now)
      continue
    }
    if (job.status === 'pending' || decision.action === 'retry') {
      const slot = decision.action === 'retry' ? decision.slot : 0
      return transition(tx, job, 'sending', 'attempt ' + (slot + 1), now, slot)
    }
  }
  return null
}
