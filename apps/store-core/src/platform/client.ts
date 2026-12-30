import { Worker } from 'node:worker_threads'
import type { State, Result, ApprovalMode, ContactResult, SettingsHistory } from '@dinehalo/contracts'
import type { Job, Reply } from './worker.ts'
import type { IdentityReply } from '../modules/sessions/index.ts'
import type { StoreJob, StoreReply } from './store.ts'
export function connect(
  path: string,
  approvalMode: ApprovalMode = 'relaxed',
  identityOnly = false,
  store = false,
  simulation = false,
) {
  const ext = import.meta.filename.endsWith('.ts') ? 'ts' : 'js'
  const worker = new Worker(new URL('./worker.' + ext, import.meta.url), {
    workerData: { path, approvalMode, identityOnly, store, simulation },
  })
  let sequence = 0
  let stopped = false
  const pending = new Map<number, { resolve: (r: Reply['value']) => void; reject: (e: Error) => void }>()
  function fail(e: Error) {
    stopped = true
    for (const p of pending.values()) p.reject(e)
    pending.clear()
  }
  worker.on('error', fail)
  worker.on('exit', () => fail(Error('Database worker stopped')))
  worker.on('message', (r: Reply) => {
    const p = pending.get(r.id)
    pending.delete(r.id)
    if (r.error) p?.reject(Error(r.error))
    else p?.resolve(r.value)
  })
  function call(job: Extract<Job, { kind: 'identity' }>): Promise<IdentityReply>
  function call(job: StoreJob): Promise<StoreReply>
  function call(job: { kind: 'pollChannel' }): Promise<boolean>
  function call(job: { kind: 'claimPrint' }): Promise<{ id: string; body: string } | null>
  function call(job: Extract<Job, { kind: 'finishPrint' }>): Promise<true>
  function call(job: Extract<Job, { kind: 'contact' }>): Promise<ContactResult>
  function call(job: { kind: 'archive' }): Promise<SettingsHistory>
  function call(job: { kind: 'state' }): Promise<State>
  function call(job: Extract<Job, { kind: 'command' }>): Promise<Result>
  function call(job: { kind: 'health' | 'close' }): Promise<true>
  function call(job: Job) {
    return new Promise<Reply['value']>((resolve, reject) => {
      if (stopped) return reject(Error('Database unavailable'))
      const id = ++sequence
      pending.set(id, { resolve, reject })
      worker.postMessage({ id, job })
    })
  }
  return {
    call,
    async close() {
      try {
        if (!stopped) await call({ kind: 'close' })
      } finally {
        await worker.terminate()
      }
    },
  }
}
