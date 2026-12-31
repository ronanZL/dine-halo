import { t as translate } from './translate.ts'
import { useCallback, useEffect, useState } from 'react'
import type { Store } from './api.ts'
type Board = {
  papers: { key: string; value: string }[]
  status: {
    open: number
    payments: number
    printing: number
    shifts: number
    version: string
    menu: number
    staff: number
    zone: string
  }
  tasks: { name: string; done: string }[]
  log: { at: number; action: string; actor: string; problem: string | null }[]
  expiry: number
  reminder: boolean
  ticket: string
  until: number
  layout: string
  next: string
  previous: string
  maintenance: string
  backup: string
}
export function M12({ api }: { api: Store; close: () => void }) {
  const [board, set] = useState<Board>()
  const [paper, slip] = useState('')
  const [ticket, edit] = useState('')
  const [message, show] = useState('')
  const [pending, remember] = useState<{ action: string; value: string; id: string }>()
  const [busy, wait] = useState(false)
  const station = api.station!
  const read = useCallback(
    async (command: object) => {
      const r = await station.access('/api/m12', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(command),
      })
      if (!r.ok) throw Error(r.status === 409 ? 'blocked' : 'unknown')
      return r.json() as Promise<Board>
    },
    [station],
  )
  const load = useCallback(
    () =>
      read({ action: 'board' })
        .then(set)
        .catch(() => show(translate('主机未响应，请重新打开运维。'))),
    [read],
  )
  useEffect(() => {
    void load()
  }, [load])
  async function run(action: string, value = '') {
    const cmd = pending ?? { action, value, id: crypto.randomUUID() }
    if (!pending && !window.confirm(action + ' · ' + value + translate(' · 确认此操作并记录当前员工？')))
      return
    wait(true)
    try {
      const result = await read(cmd)
      remember(undefined)
      show(cmd.action === 'inspect' ? JSON.stringify(result) : translate('已记录 · ') + cmd.id)
      await load()
    } catch (e) {
      if (e instanceof Error && e.message === 'blocked') {
        remember(undefined)
        show(translate('操作被拒绝，请核对岗位、工单有效期、营业状态和未决任务。'))
      } else {
        remember(cmd)
        show(translate('结果未知，请用原编号重查。'))
      }
    } finally {
      wait(false)
    }
  }
  if (!board) return <p>{message || translate('读取门店状态…')}</p>
  const { status: s } = board
  const owner = station.session.role === 'owner'
  return (
    <section style={{ lineHeight: 1.8 }}>
      <h2>
        {translate('开店检查 ·')} {s.version}
      </h2>
      <p>
        {translate('时区')} {s.zone} {translate('· 菜单')} {s.menu} {translate('· 启用员工')} {s.staff}{' '}
        {translate('· 营业中')} {s.open} {translate('· 未结班')} {s.shifts} {translate('· 待查')}{' '}
        {s.payments} {translate('· 待打印')} {s.printing}
      </p>
      <p role="status">{message}</p>
      {pending && (
        <button disabled={busy} onClick={() => void run(pending.action)}>
          {translate('重查')} {pending.id}
        </button>
      )}
      <fieldset disabled={busy || !!pending} style={{ display: 'grid', gap: 12 }}>
        <h3>{translate('岗位训练 · 仅登记本人已完成的演练')}</h3>
        <div
          style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(240px,1fr))', gap: 8 }}
        >
          {board.tasks.map((t) => (
            <button key={t.name} onClick={() => void run('train', t.name)}>
              {t.name} {t.done ? '✓ ' + t.done : translate('待验')}
            </button>
          ))}
        </div>
        <h3>{translate('故障手写单核销')}</h3>
        <p>{translate('核对原收据后登记，限当前营业日。不会自动送厨或扣款。')}</p>
        <input
          placeholder={translate('手写单号/成功收款命令号')}
          aria-label={translate('手写单与收款')}
          value={paper}
          onChange={(e) => slip(e.target.value)}
        />
        <button onClick={() => void run('paper', paper)}>{translate('登记已核对手写单')}</button>
        {board.papers.map((p) => (
          <code key={p.key}>
            {p.key.slice(6)} · {p.value}
          </code>
        ))}
        <h3>{translate('订单默认入口 · 店主、经理、收银员')}</h3>
        <p>
          {translate('当前')}
          {board.layout === 'dispatch' ? translate('平台订单') : translate('订单列表')}{' '}
          {translate('·\n          服务员仅使用订单列表。营业时可预选，打烊进入维护后才能生效。')}{' '}
        </p>
        {owner && (
          <div>
            <button onClick={() => void run('stage', 'shift')}>{translate('预选订单列表')}</button>
            <button onClick={() => void run('stage', 'dispatch')}>{translate('预选平台订单')}</button>
            {board.next && (
              <button disabled={!board.maintenance} onClick={() => void run('apply')}>
                {translate('启用')}
                {board.next === 'dispatch' ? translate('平台订单') : translate('订单列表')}
              </button>
            )}
            {board.previous && (
              <button disabled={!board.maintenance} onClick={() => void run('rollback')}>
                {translate('回退到')}
                {board.previous === 'dispatch' ? translate('平台订单') : translate('订单列表')}
              </button>
            )}
          </div>
        )}
        <h3>{translate('备份与维护')}</h3>
        <code style={{ overflowWrap: 'anywhere' }}>
          {board.backup === 'failed'
            ? translate('备份失败，检查磁盘、对象目录和密钥')
            : board.backup || translate('尚无有效备份记录')}
        </code>
        {owner && (
          <button onClick={() => void run(board.maintenance ? 'release' : 'prepare')}>
            {board.maintenance
              ? translate('已完成核对，恢复营业')
              : translate('打烊后暂停接单并进入维护')}
          </button>
        )}
        <h3>{translate('订阅 · 仅人工登记，无自动扣款')}</h3>
        <p>
          {board.expiry ? new Date(board.expiry).toLocaleString() : translate('未开通')}{' '}
          {board.reminder ? translate('请核实续期，不影响本地营业') : ''}
        </p>
        {owner && (
          <div>
            {[30, 90, 365].map((n) => (
              <button key={n} onClick={() => void run('renew', String(n))}>
                {translate('开通或续期')} {n} {translate('天')}{' '}
              </button>
            ))}
          </div>
        )}
        <h3>{translate('本机支持工单')}</h3>
        {board.ticket ? (
          <div>
            {board.ticket} {translate('· 截止')} {new Date(board.until).toLocaleTimeString()}
            <button onClick={() => void run('inspect', board.ticket)}>{translate('只读诊断')}</button>
            <button onClick={() => void run('restart', board.ticket)}>
              {translate('批准重启打印服务')}
            </button>
            <button onClick={() => void run('revoke', board.ticket)}>{translate('撤销授权')}</button>
          </div>
        ) : (
          <div>
            <input
              aria-label={translate('工单号')}
              placeholder={translate('工单号')}
              value={ticket}
              onChange={(e) => edit(e.target.value)}
            />
            <button onClick={() => void run('grant', ticket)}>{translate('授权 30 分钟')}</button>
          </div>
        )}
        <h3>{translate('最近操作')}</h3>
        {board.log.map((item, i) => (
          <div key={i}>
            {new Date(item.at).toLocaleString()} · {item.actor} · {item.action} ·{' '}
            {item.problem ?? translate('成功')}
          </div>
        ))}
      </fieldset>
    </section>
  )
}
