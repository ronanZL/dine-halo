import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Command, Result, State, Staff } from '../packages/contracts/src/index.ts'
import type * as Core from '../apps/store-core/src/server.ts'
import type * as Pricing from '../packages/pricing/src/index.ts'
import { serve } from '../apps/pos/test/preview.ts'

const core = '../apps/store-core/dist/server.js'
const pricing = '../packages/pricing/dist/index.js'
const { createServer }: typeof Core = await import(core)
const { demoMenu }: typeof Pricing = await import(pricing)
type Input<C = Command> = C extends Command ? Omit<C, 'terminal' | 'commandId'> : never

async function prepare(app: Awaited<ReturnType<typeof createServer>>, mode: 'open' | 'dinner') {
  const state = async () => (await app.inject('/api/state')).json<State>()
  const run = async (input: Input) => {
    const result = (
      await app.inject({
        method: 'POST',
        url: '/api/commands',
        payload: { ...input, terminal: 'POS-TRIAL', commandId: randomUUID() },
      })
    ).json<Result>()
    if (!result.ok) throw Error(input.kind + ' ' + result.error.code)
    return result.result
  }
  const dayId = (await run({ kind: 'openDay' })).entityId
  const menu = demoMenu()
  menu.lunchHours = '* 00:00-24:00'
  for (const [code, price] of Object.entries({ D12: 1000, D18: 1100, T01: 1200, A01: 1300, C12: 1201 }))
    menu.products.find((p) => p.code === code)!.base = price
  await run({
    kind: 'activate',
    menu,
    revision: (await state()).catalog.revision,
    reason: 'M4 dinner',
    approvedBy: 'Demo Chen',
  })
  if (mode === 'open') return
  const seat = async (tableId: string, actor: Staff) =>
    (await run({ kind: 'seat', tableId, dayId, actor, guests: 2 })).entityId
  const a = await seat('A03', 'Demo Lin'),
    b = await seat('A05', 'Demo Chen')
  const ref = async (orderId: string) => ({
    orderId,
    dayId,
    actor: orderId === a ? ('Demo Lin' as const) : ('Demo Chen' as const),
    version: (await state()).orders.find((o) => o.id === orderId)!.version,
  })
  const add = async (orderId: string, code: string, seatNo?: number) => {
    const offer = (await state()).menu.find((o) => o.code === code)!
    const result = await run({
      ...(await ref(orderId)),
      kind: 'add',
      code,
      revision: offer.revision,
      ...(offer.basis ? { basis: offer.basis } : {}),
      ...(seatNo ? { seatNo, choices: [] } : { shared: true, choices: ['egg', 'white'] }),
    })
    return result.portionId!
  }
  const x = await add(a, 'D12', 1),
    y = await add(a, 'D18', 2),
    z = await add(b, 'T01', 1),
    w = await add(b, 'A01', 2)
  await run({ ...(await ref(a)), kind: 'send', portionIds: [x, y] })
  await run({ ...(await ref(b)), kind: 'send', portionIds: [z, w] })
  const targets = (await state()).dining!.sessions.map(({ sessionId, version, orderVersion }) => ({
    sessionId,
    version,
    orderVersion,
  }))
  await run({ dayId, kind: 'mergeTables', targets, server: 'Demo Lin' })
  const shared = await add(a, 'C12')
  await run({ ...(await ref(a)), kind: 'send', portionIds: [shared] })
  await run({ ...(await ref(a)), kind: 'resolveShared', portionId: shared })
  await run({
    dayId,
    kind: 'saveSplit',
    confirm: true,
    targets: (await Promise.all([ref(a), ref(b)])).map(({ orderId, version }) => ({ orderId, version })),
    bills: [{ portionIds: [x, z] }, { portionIds: [y] }, { portionIds: [w] }],
    rules: [{ method: 'equal', portionIds: [shared], targets: [{ bill: 1 }, { bill: 2 }] }],
  })
}

export async function startTrial(mode: 'open' | 'dinner' = 'dinner') {
  const root = fileURLToPath(new URL('../.local/m4-trials/', import.meta.url))
  mkdirSync(root, { recursive: true })
  const dbPath = join(mkdtempSync(join(root, 'demo-')), 'store.sqlite')
  let app = await createServer({ dbPath })
  const host = '127.0.0.1'
  try {
    await prepare(app, mode)
    const target = await app.listen({ host, port: 0 })
    const pos = await serve(target)
    return {
      url: pos.url,
      dbPath,
      async restart() {
        await app.close()
        app = await createServer({ dbPath })
        await app.listen({ host, port: Number(new URL(target).port) })
      },
      async close() {
        try {
          await pos.close()
        } finally {
          await app.close()
        }
      },
    }
  } catch (error) {
    await app.close()
    throw error
  }
}
