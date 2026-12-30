import type { WorkBody, KitchenConfig } from '@dinehalo/contracts'
import { newId, type Schema, type Tx } from '../../platform/schema.ts'
export type TicketBody = {
  target: KitchenConfig['printers'][number] | null
  title: string
  lines: string[]
  work?: WorkBody
  workVersion?: number
  previous?: WorkBody
  orderId?: string
  portionId?: string
  station?: string
  receiptId?: string
}
type Job = Schema['kitchen_jobs']
export async function enqueueJob(
  tx: Tx,
  kind: Job['kind'],
  body: TicketBody,
  at: number,
  workId: string | null = null,
  original: string | null = null,
  manual = false,
) {
  const id = newId<string>()
  await tx
    .insertInto('kitchen_jobs')
    .values({
      id,
      kind,
      work_id: workId,
      body: JSON.stringify(body),
      printer: body.target?.id ?? '',
      status: manual ? 'manual' : 'pending',
      created: at,
      first_failure: null,
      slot: 0,
      original,
      detail: '',
      version: 1,
    })
    .execute()
  return id
}
export async function enqueueWork(
  tx: Tx,
  work: Schema['kitchen_work'],
  kind: 'production' | 'change',
  at: number,
) {
  const body = JSON.parse(work.body) as WorkBody
  for (const target of body.printers) {
    await enqueueJob(
      tx,
      kind,
      {
        target,
        title:
          kind === 'production'
            ? body.remakeOf
              ? '重做 / REMAKE'
              : '制作 / MAKE'
            : work.notice === 'void'
              ? '撤销 / VOID'
              : '改菜 / CHANGE',
        lines: [],
        work: body,
        workVersion: work.version,
        ...(work.previous ? { previous: JSON.parse(work.previous) as WorkBody } : {}),
        orderId: work.order_id,
        portionId: work.portion_id,
        station: work.station,
      },
      at,
      work.id,
    )
  }
}
export async function stopProduction(tx: Tx, workId: string) {
  await tx
    .updateTable('kitchen_jobs')
    .set((eb) => ({ status: 'stopped', detail: 'superseded', version: eb('version', '+', 1) }))
    .where('work_id', '=', workId)
    .where('status', 'in', ['pending', 'unsent'])
    .execute()
}
