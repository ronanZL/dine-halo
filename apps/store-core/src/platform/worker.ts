import { settingsArchive } from '../modules/settings/index.ts'
import type { SettingsHistory } from '@dinehalo/contracts'
import { parentPort, workerData } from 'node:worker_threads'
import type { Command, Result, State, ApprovalMode } from '@dinehalo/contracts'
import { initContacts, purge, accessContact, contactsEnabled } from './contacts.ts'
import type { ContactRequest, ContactResult } from '@dinehalo/contracts'
import { initialize } from './database.ts'
import { attachSimulation, checkSimulationPath } from './simulation.ts'
import { recoverQueued, processChannel } from '../modules/billing/index.ts'
import { acquireStoreInstance } from './store-instance.ts'
import { seedDemo } from './demo.ts'
import { runStore, type StoreJob, type StoreReply } from './store.ts'
import { createApprovals } from '../modules/approval/index.ts'
import { execute } from './commands.ts'
import { snapshot } from '../queries.ts'
import { claimJob, finishJob, recoverSending } from '../modules/kitchen/index.ts'
import type { Outcome } from './printing.ts'
import {
  initializeIdentity,
  prepareSessionLookup,
  type IdentityJob,
  type IdentityReply,
} from '../modules/sessions/index.ts'
export type Job =
  | { kind: 'pollChannel' }
  | { kind: 'claimPrint' }
  | { kind: 'finishPrint'; id: string; outcome: Outcome; detail: string }
  | IdentityJob
  | StoreJob
  | { kind: 'contact'; input: ContactRequest; requestId: string }
  | { kind: 'command'; command: Command; requestId: string }
  | { kind: 'archive' }
  | { kind: 'state' | 'close' | 'health' }
export type Reply = {
  id: number
  value?:
    | SettingsHistory
    | State
    | Result
    | ContactResult
    | IdentityReply
    | boolean
    | StoreReply
    | { id: string; body: string }
    | null
  error?: string
}
const port = parentPort!
const secured = workerData.identityOnly || workerData.store
const releaseInstance = workerData.store ? acquireStoreInstance(workerData.path) : undefined
if (workerData.simulation && (!workerData.store || workerData.identityOnly))
  throw Error('Simulation requires store mode')
checkSimulationPath(workerData.path, workerData.simulation)
const db = await initialize(workerData.path, secured)
const lab = workerData.simulation ? await attachSimulation(db, workerData.path) : undefined
if (!workerData.identityOnly || (await db.selectFrom('contact_store').select('id').executeTakeFirst())) {
  await initContacts(db, workerData.path)
  if (secured && !contactsEnabled()) throw Error('Missing or invalid contact key')
}
const identity = secured ? await initializeIdentity(db, workerData.path) : null
const lookup = workerData.store ? await prepareSessionLookup(db, workerData.path) : null
const approvals = lookup ? await createApprovals(db, workerData.path) : null
if (lookup && !(await db.selectFrom('stores').select('id').executeTakeFirst()))
  await db.transaction().execute(seedDemo)
const mode: ApprovalMode = workerData.approvalMode
if (lookup) await db.transaction().execute(recoverSending)
if (lab) await db.transaction().execute(recoverQueued)
let queue = Promise.resolve()
import { tickM8 } from '../modules/m8/index.ts'
import { createSync } from '../modules/m9/index.ts'
let nextOpeningCheck = 0
let closing = false
const sync = createSync(db, (fn) => {
  if (closing) return Promise.reject(Error('CLOSED'))
  const work = queue.then(() => {
    if (closing) throw Error('CLOSED')
    return fn()
  })
  queue = work.then(
    () => {},
    () => {},
  )
  return work
})
if (lookup) sync.start()
port.on('message', ({ job, id }: { job: Job; id: number }) => {
  // Do not interleave commands while Kysely yields between statements.
  queue = queue
    .then(async () => {
      let value: Reply['value'] = true
      if (job.kind !== 'close' && !identity) await purge(db)
      if (lookup && job.kind === 'claimPrint' && Date.now() >= nextOpeningCheck) {
        nextOpeningCheck = Date.now() + 15000
        await tickM8(db, new Date().toISOString())
      }
      if (job.kind === 'pollChannel' && lab) {
        value = await processChannel(db, lab)
      } else if (job.kind === 'claimPrint' && lookup) {
        value = await db.transaction().execute((tx) => claimJob(tx, Date.now()))
      } else if (job.kind === 'finishPrint' && lookup) {
        await db
          .transaction()
          .execute((tx) => finishJob(tx, job.id, job.outcome, job.detail, Date.now()))
      } else if (job.kind === 'store' && lookup && approvals) {
        if (job.route !== 'events') await purge(db)
        const response = await runStore(db, lookup, job, mode, approvals, sync)
        if (typeof response === 'function') {
          void response()
            .then((value) => port.postMessage({ id, value }))
            .catch(() => port.postMessage({ id, error: 'Cloud operation failed' }))
          return
        }
        value = response
        if (
          response.status === 200 &&
          (job.route === 'command' ||
            (['kitchen', 'm10', 'm12', 'm8'].includes(job.route) &&
              job.input &&
              typeof job.input === 'object' &&
              'commandId' in job.input))
        )
          sync.changed()
      } else if (job.kind === 'identity') {
        if (!identity) throw Error('Identity mode required')
        value = await identity(job)
      } else if (identity && job.kind !== 'health' && job.kind !== 'close') throw Error('Demo disabled')
      if (job.kind === 'contact') value = await accessContact(db, job.input, job.requestId)
      if (job.kind === 'command') value = await execute(db, job.command, job.requestId, mode)
      if (job.kind === 'archive') value = await db.transaction().execute(settingsArchive)
      if (job.kind === 'state') value = await db.transaction().execute((tx) => snapshot(tx, mode))
      if (job.kind === 'close') {
        closing = true
        sync.stop()
        lab?.close()
        await db.destroy()
        releaseInstance?.()
      }
      port.postMessage({ id, value })
      if (job.kind === 'close') port.close()
    })
    .catch(() => {
      port.postMessage({ id, error: 'Database operation failed' })
    })
})
