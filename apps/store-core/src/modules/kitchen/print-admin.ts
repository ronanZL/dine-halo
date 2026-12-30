import type { KitchenRequest, PrintBoard } from '@dinehalo/contracts'
import type { Tx } from '../../platform/schema.ts'
import { requireRule } from '../../platform/errors.ts'
import { readConfig } from './config.ts'
import { enqueueJob, type TicketBody } from './jobs.ts'
import { ticketLines } from './ticket.ts'
type Input = Extract<KitchenRequest, { action: 'print' | 'testPrint' }>
export async function printBoard(tx: Tx): Promise<PrintBoard> {
  const { config } = await readConfig(tx)
  const jobs = await tx.selectFrom('kitchen_jobs').selectAll().orderBy('created', 'desc').execute()
  const attempts = Map.groupBy(
    await tx.selectFrom('kitchen_attempts').selectAll().orderBy('seq').execute(),
    (x) => x.job_id,
  )
  return {
    ok: true,
    printers: config.printers.map((p) => p.id),
    jobs: jobs.map((row) => ({
      id: row.id,
      workId: row.work_id,
      kind: row.kind,
      status: row.status,
      version: row.version,
      created: row.created,
      printer: row.printer,
      original: row.original,
      detail: row.detail,
      lines: ticketLines(JSON.parse(row.body) as TicketBody),
      attempts: (attempts.get(row.id) ?? []).map(({ at, event, detail }) => ({ at, event, detail })),
    })),
  }
}
export async function printAction(tx: Tx, input: Input, at: number, actor: string) {
  const { config } = await readConfig(tx)
  const target = config.printers.find((p) => p.id === input.printer)
  if (input.action === 'testPrint') {
    requireRule(target, 'KITCHEN_ROUTE')
    return enqueueJob(
      tx,
      'test',
      {
        target,
        title: '测试页 / TEST ONLY',
        lines: [
          '松庭小馆 · Pine Garden',
          target.id,
          '左宗鸡 / General Tso’s Chicken',
          '免葱 · No scallions',
          new Date(at).toISOString(),
        ],
      },
      at,
    )
  }
  const job = await tx
    .selectFrom('kitchen_jobs')
    .selectAll()
    .where('id', '=', input.jobId)
    .executeTakeFirst()
  requireRule(job && job.version === input.version, 'VERSION_CONFLICT')
  requireRule(input.reason.trim(), 'REASON_REQUIRED')
  const detail = actor + ' · ' + input.reason
  const body = JSON.parse(job.body) as TicketBody
  const step = input.step
  if (step === 'verify') requireRule(job.status === 'unknown', 'INVALID_STATE')
  else if (step === 'resolve')
    requireRule(['unknown', 'expired', 'unsent', 'stopped'].includes(job.status), 'INVALID_STATE')
  else if (step === 'issue') requireRule(job.status === 'manual', 'INVALID_STATE')
  else if (step === 'reroute') {
    requireRule(
      ['unsent', 'expired'].includes(job.status) && target && target.id !== job.printer,
      'INVALID_STATE',
    )
    if (job.work_id) {
      const work = await tx
        .selectFrom('kitchen_work')
        .selectAll()
        .where('id', '=', job.work_id)
        .executeTakeFirstOrThrow()
      // An expired ticket can outlive several changes to the same work ID.
      // Older snapshots predate workVersion, so also compare the frozen instructions.
      requireRule(
        (body.workVersion === undefined || body.workVersion === work.version) &&
          JSON.stringify(body.work) === work.body &&
          (body.previous ? JSON.stringify(body.previous) : null) === work.previous,
        'INVALID_STATE',
      )
      requireRule(
        job.kind === 'production'
          ? work.active && !work.notice && ['pending', 'unknown'].includes(work.progress)
          : work.notice && !work.ack,
        'INVALID_STATE',
      )
    }
  } else requireRule(['resolved', 'submitted', 'stopped'].includes(job.status), 'INVALID_STATE')
  const status = step === 'copy' ? job.status : step === 'verify' ? 'unsent' : 'resolved'
  await tx
    .updateTable('kitchen_jobs')
    .set({
      status,
      detail,
      version: job.version + 1,
      ...(step === 'verify' ? { slot: 3, first_failure: at } : {}),
    })
    .where('id', '=', job.id)
    .execute()
  await tx.insertInto('kitchen_attempts').values({ job_id: job.id, at, event: step, detail }).execute()
  if (step === 'resolve' || step === 'verify') return job.id
  const printer = input.printer ? target : body.target
  requireRule(printer, 'KITCHEN_ROUTE')
  const mark =
    step === 'copy' ? '补打 · 不重做 / COPY ONLY ' : step === 'reroute' ? '转印 / REROUTE ' : ''
  return enqueueJob(
    tx,
    job.kind,
    { ...body, target: printer, title: mark + body.title },
    at,
    job.work_id,
    job.id,
  )
}
