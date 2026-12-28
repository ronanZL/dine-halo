import { settingsArchive } from '../modules/settings/index.ts'
import type { SettingsHistory } from '@dinehalo/contracts'
import { parentPort, workerData } from 'node:worker_threads'
import type { Command, Result, State, ApprovalMode } from '@dinehalo/contracts'
import { initContacts, purge, accessContact } from './contacts.ts'
import type { ContactRequest, ContactResult } from '@dinehalo/contracts'
import { initialize } from './database.ts'
import { execute } from './commands.ts'
import { snapshot } from '../queries.ts'
export type Job =
  | { kind: 'contact'; input: ContactRequest; requestId: string }
  | { kind: 'command'; command: Command; requestId: string }
  | { kind: 'archive' }
  | { kind: 'state' | 'close' | 'health' }
export type Reply = {
  id: number
  value?: SettingsHistory | State | Result | ContactResult | true
  error?: string
}
const port = parentPort!
const db = await initialize(workerData.path)
await initContacts(db, workerData.path)
const mode: ApprovalMode = workerData.approvalMode
let queue = Promise.resolve()
port.on('message', ({ job, id }: { job: Job; id: number }) => {
  // Do not interleave commands while Kysely yields between statements.
  queue = queue
    .then(async () => {
      let value: Reply['value'] = true
      if (job.kind !== 'close') await purge(db)
      if (job.kind === 'contact') value = await accessContact(db, job.input, job.requestId)
      if (job.kind === 'command') value = await execute(db, job.command, job.requestId, mode)
      if (job.kind === 'archive') value = await db.transaction().execute(settingsArchive)
      if (job.kind === 'state') value = await db.transaction().execute((tx) => snapshot(tx, mode))
      if (job.kind === 'close') await db.destroy()
      port.postMessage({ id, value })
      if (job.kind === 'close') port.close()
    })
    .catch(() => {
      port.postMessage({ id, error: 'Database operation failed' })
    })
})
