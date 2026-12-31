import { sql } from 'kysely'
import type { DB, Tx } from '../../platform/schema.ts'
import type { EmployeeRole } from '@dinehalo/contracts'
type Context = { actor: string; terminal: string; role: EmployeeRole; requestId: string }
const day = 86400000
const tasks = [
  '时区与营业日',
  '菜单核价与回退',
  '岗位与配对',
  '网络与路由',
  '分厨试打',
  '退菜与退款',
  '待查核实',
  '交班复点',
  '手写补录',
  '备份恢复',
]
async function diagnostic(tx: Tx) {
  return (
    await sql<{
      open: number
      payments: number
      printing: number
      shifts: number
      version: string
      menu: number
      staff: number
      zone: string
    }>`select
(select count(*) from days where closed is null) as open,
(select count(*) from m7_ops where body->>'status' not in ('succeeded','notApplied')) as payments,
(select count(*) from kitchen_jobs where status in ('pending','sending','unknown','unsent')) as printing,
(select count(*) from m8_days b,json_each(b.body,'$.shifts') s where s.value->>'stage'!='done') as shifts,
(select max(name) from kysely_migration) as version,
(select count(*) from menu) as menu,
(select count(*) from employees where active=1) as staff,
(select zone from stores limit 1) as zone`.execute(tx)
  ).rows[0]!
}
export async function m12(db: DB, input: unknown, ctx: Context) {
  if (ctx.role !== 'owner' && ctx.role !== 'manager') return { status: 403, body: { ok: false } }
  const { actor, terminal, requestId } = ctx
  const c = input as Record<string, unknown> | null
  const { action, id = '', value = '' } = c ?? {}
  if (
    !c ||
    Object.keys(c).some((k) => !['action', 'id', 'value'].includes(k)) ||
    typeof action !== 'string' ||
    ![
      'board',
      'grant',
      'inspect',
      'revoke',
      'renew',
      'train',
      'prepare',
      'release',
      'restart',
      'paper',
      'stage',
      'apply',
      'rollback',
    ].includes(action) ||
    typeof value !== 'string' ||
    value.length > 80 ||
    typeof id !== 'string' ||
    (action !== 'board' && !/^[\da-f-]{36}$/i.test(id))
  )
    return { status: 400, body: { ok: false } }
  let restart = false
  const now = Date.now()
  const fingerprint = JSON.stringify([actor, terminal, action, value])
  try {
    const body: unknown = await db.transaction().execute(async (tx) => {
      const read = async (key: string) =>
        (await sql<{ value: string }>`select value from m12_config where key=${key}`.execute(tx)).rows[0]
          ?.value ?? ''
      const set = async (key: string, v: string) => {
        await sql`insert into m12_config values(${key},${v}) on conflict(key) do update set value=excluded.value`.execute(
          tx,
        )
      }
      const ticket = await read('ticket'),
        until = Number(await read('until'))
      if (['inspect'].includes(action) && (!ticket || ticket !== value || until <= now)) throw Error()
      const prev = (
        await sql<{
          fingerprint: string
          result: string
        }>`select fingerprint,result from m12_log where id=${id} and result is not null`.execute(tx)
      ).rows[0]
      if (prev) {
        if (prev.fingerprint !== fingerprint) throw Error()
        return JSON.parse(prev.result) as unknown
      }
      const status = await diagnostic(tx)
      const expiry = Number(await read('expiry'))
      if (action === 'board') {
        const log = (
          await sql<{
            at: number
            actor: string
            action: string
            problem: string | null
          }>`select at,actor,action,problem from m12_log order by seq desc limit 20`.execute(tx)
        ).rows
        return {
          papers: (
            await sql<{
              key: string
              value: string
            }>`select key,value from m12_config where key like 'paper:%' order by rowid desc limit 30`.execute(
              tx,
            )
          ).rows,
          status,
          log,
          expiry,
          reminder: expiry < now + 7 * day,
          ticket: until > now ? ticket : '',
          until,
          tasks: await Promise.all(tasks.map(async (name) => ({ name, done: await read(name) }))),
          layout: (await read('layout')) || 'shift',
          next: await read('next'),
          previous: await read('previous'),
          maintenance: await read('maintenance'),
          backup: await read('backup'),
        }
      }
      if (action === 'renew') {
        if (ctx.role !== 'owner' || !['30', '90', '365'].includes(value)) throw Error()
        await set('expiry', String(Math.max(now, expiry) + Number(value) * day))
      }
      if (action === 'paper') {
        const [number, ref, ...extra] = value.split('/')
        if (
          extra.length ||
          !number ||
          !ref ||
          !/^[A-Z0-9-]{2,30}$/.test(number) ||
          !/^[-0-9a-f]{36}$/.test(ref)
        )
          throw Error()
        const payment = (
          await sql`select id from m7_ops where id=${ref} and body->>'action'='charge' and body->>'status'='succeeded' and body->>'dayId' in (select id from days where closed is null) and not exists(select 1 from m7_ops where body->>'paymentId'=${ref} and body->>'action'='void' and body->>'status'='succeeded')`.execute(
            tx,
          )
        ).rows[0]
        if (!payment || (await read('paper:' + number)) || (await read('receipt:' + ref))) throw Error()
        await set('paper:' + number, ref)
        await set('receipt:' + ref, number)
      }
      if (action === 'train') {
        if (!tasks.includes(value)) throw Error()
        await set(value, actor + ' · ' + new Date(now).toISOString())
      }
      if (action === 'grant') {
        if (!/^[A-Za-z0-9-]{2,40}$/.test(value) || until > now) throw Error()
        await set('ticket', value)
        await set('until', String(now + 30 * 60000))
      }
      if (['revoke', 'restart'].includes(action) && (!ticket || ticket !== value || until <= now))
        throw Error()
      if (action === 'revoke') await set('until', '0')
      if (action === 'restart') {
        if (status.printing) throw Error()
        restart = true
      }
      if (action === 'stage') {
        if (ctx.role !== 'owner' || !['dispatch', 'shift'].includes(value)) throw Error()
        await set('next', value)
      }
      if (action === 'apply' || action === 'rollback') {
        const next = await read(action === 'apply' ? 'next' : 'previous')
        if (
          ctx.role !== 'owner' ||
          !next ||
          !(await read('maintenance')) ||
          status.open ||
          status.shifts ||
          status.payments ||
          status.printing
        )
          throw Error()
        await set('previous', (await read('layout')) || 'shift')
        await set('layout', next)
        await set('next', '')
      }
      if (action === 'prepare') {
        if (status.open || status.shifts || status.payments || status.printing || ctx.role !== 'owner')
          throw Error()
        await set('maintenance', id)
      }
      if (action === 'release') {
        if (ctx.role !== 'owner') throw Error()
        await set('maintenance', '')
      }
      const result =
        action === 'inspect'
          ? {
              version: status.version,
              printing: status.printing,
              payments: status.payments,
              shifts: status.shifts,
            }
          : { ok: true, id }
      await sql`insert into m12_log(id,actor,terminal,request,at,action,fingerprint,result) values(${id},${actor},${terminal},${requestId},${now},${action},${fingerprint},${JSON.stringify(result)})`.execute(
        tx,
      )
      return result
    })
    return { status: 200, body, restart }
  } catch {
    await sql`insert into m12_log(id,actor,terminal,request,at,action,problem) values(${id},${actor},${terminal},${requestId},${now},${action},'denied')`.execute(
      db,
    )
    return { status: 409, body: { ok: false } }
  }
}
