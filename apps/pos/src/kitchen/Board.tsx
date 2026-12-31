import { useState } from 'react'
import type {
  SessionView,
  KitchenRequest,
  WorkView,
  WorkBoard,
  PrintBoard,
  JobView,
} from '@dinehalo/contracts'
import type { Labels } from '../identity/AccountForm.tsx'
import { useLiveBoard } from './live.tsx'
import './board.css'

type Props = { token: string; t: Labels }
type Display = { session: SessionView; t: Labels; english: boolean }
type Work = Extract<KitchenRequest, { action: 'work' }>
type Print = Extract<KitchenRequest, { action: 'print' }>
const short = (s: string) => s.slice(-7)
function details(body: WorkView['body'], english: boolean) {
  return [english ? body.en : body.zh, body.spec, ...body.options, ...body.modifiers, body.note]
    .filter(Boolean)
    .join(' · ')
}
function Portion({
  item,
  session,
  t,
  english,
  submit,
  now,
}: { item: WorkView; submit: (input: Work) => Promise<void>; now: number } & Display) {
  const [reason, setReason] = useState('')
  const { id, version, body, notice, ack, alert, progress } = item
  const cashier = session.role === 'cashier' && body.mode === 'paper'
  const manager = ['manager', 'owner'].includes(session.role)
  const write = !item.delivered && (manager || session.role === 'kitchen' || cashier)
  const states = {
    unknown: t('进度未知', 'Unknown'),
    started: t('制作中', 'In progress'),
    completed: t('已完成', 'Completed'),
    pending: t('待制作', 'Pending'),
    stopped: t('已停做', 'Stopped'),
  }
  const minutes = Math.max(0, Math.floor((now - item.fired) / 60000))
  function action(step: Work['step'], label: string, primary = false) {
    return (
      <button
        type="button"
        className={primary ? 'primary' : 'secondary'}
        disabled={step === 'remake' && !reason.trim()}
        onClick={() =>
          void submit({
            action: 'work',
            commandId: crypto.randomUUID(),
            workId: id,
            version,
            step,
            ...(step === 'remake' ? { reason: reason.trim() } : {}),
          })
        }
      >
        {label}
      </button>
    )
  }
  return (
    <div className="kb-portion" data-alert={alert}>
      <div className="id-row">
        <strong>
          {item.currentTable ??
            body.tableId ??
            (body.pickup != null ? '#' + body.pickup : t('快单', 'Quick'))}
        </strong>
        {body.tableId && item.currentTable && body.tableId !== item.currentTable && (
          <span>
            {t('原桌', 'From')} {body.tableId}
          </span>
        )}
        {body.seat != null && (
          <span>
            {t('座', 'Seat')} {body.seat}
          </span>
        )}
        <span>
          {t('批次', 'Batch')} {body.batchNo}
        </span>
        <span>{states[progress]}</span>
        {item.delivered && <span>{t('已交付', 'Delivered')}</span>}
        <strong className="id-end">
          {alert === 'overdue' ? t('超时', 'Overdue') : alert === 'warning' ? t('预警', 'Warning') : ''}{' '}
          {minutes} {t('分钟', 'min')}
        </strong>
      </div>
      <small title={item.orderId + ' / ' + item.portionId}>
        {t('订单', 'Order')} {short(item.orderId)} · {t('份号', 'Portion')} {short(item.portionId)} ·{' '}
        {item.component}
      </small>
      {notice && (
        <div className="kb-warning">
          <b>
            {notice === 'void' ? t('撤销', 'Void') : t('改菜', 'Change')} ·{' '}
            {ack ? t('已确认，待处置', 'Acknowledged, choose action') : t('待确认', 'Acknowledge first')}
          </b>
          {item.previous && (
            <p>
              {t('原做法', 'Before')} · {details(item.previous, english)}
            </p>
          )}
          {notice === 'change' && (
            <p>
              {t('新做法', 'After')} · {details(body, english)}
            </p>
          )}
          {body.reason && <p>{body.reason}</p>}
        </div>
      )}
      {write && (
        <div className="id-row">
          {cashier && <small>{t('请向档口核实后代录', 'Verify with the station first')}</small>}
          {notice ? (
            !ack ? (
              action('ack', t('确认提醒', 'Acknowledge'), true)
            ) : notice === 'void' ? (
              action('stop', t('确认停做', 'Stop cooking'), true)
            ) : (
              <>
                {action('continue', t('继续制作', 'Continue'), true)}
                {!cashier && (
                  <>
                    <input
                      aria-label={t('损耗与重做原因', 'Waste and remake reason')}
                      placeholder={t('损耗与重做原因', 'Waste and remake reason')}
                      value={reason}
                      maxLength={160}
                      onChange={(e) => setReason(e.target.value)}
                    />
                    {action('remake', t('重做', 'Remake'))}
                  </>
                )}
              </>
            )
          ) : (
            item.active && (
              <>
                {!cashier &&
                  (progress === 'pending' || progress === 'unknown') &&
                  action('start', t('开始制作', 'Start'), true)}
                {progress !== 'completed' &&
                  progress !== 'stopped' &&
                  action(
                    'complete',
                    cashier ? t('代录完成', 'Record completion') : t('完成制作', 'Complete'),
                    progress === 'started' || cashier,
                  )}
                {progress === 'completed' && action('recall', t('召回', 'Recall'))}
              </>
            )
          )}
        </div>
      )}
    </div>
  )
}

export type KitchenTarget = 'all' | 'overdue' | 'warning' | 'notices' | 'printing'
export function KitchenBoard({
  token,
  t,
  session,
  english,
  initialFilter = 'all',
}: Props & Display & { initialFilter?: Exclude<KitchenTarget, 'printing'> }) {
  const [acrossOrders, group] = useState(false)
  const [station, choose] = useState('')
  const [filter, select] = useState<string>(initialFilter)
  const { data, banner, submit, disabled } = useLiveBoard<WorkBoard>(
    token,
    { action: 'board', acrossOrders },
    t,
  )
  const all = data?.items ?? []
  const stations = [
    ...new Set([
      ...(session.stations ?? []),
      ...all.map((item) => item.station),
      ...(station ? [station] : []),
    ]),
  ]
  const byId = new Map(
    all
      .filter(
        (item) =>
          (!station || station === item.station) &&
          (filter === 'all' ||
            filter === item.alert ||
            (filter === 'notices' && !!item.notice) ||
            (filter === 'attention'
              ? !!item.notice || item.alert !== 'none'
              : filter === 'active'
                ? item.progress !== 'completed' && item.progress !== 'stopped'
                : item.progress === filter)),
      )
      .map((item) => [item.id, item]),
  )
  const seen = new Set<string>()
  const groups: WorkView[][] = []
  for (const ids of data?.groups ?? []) {
    const rows = ids.flatMap((id) => byId.get(id) ?? [])
    rows.forEach((item) => seen.add(item.id))
    if (rows.length) groups.push(rows)
  }
  for (const item of byId.values()) if (!seen.has(item.id)) groups.push([item])
  return (
    <div className="kb-pane">
      <div className="id-row kb-toolbar">
        <h1>{t('厨房进度', 'Kitchen display')}</h1>
        <button aria-pressed={!acrossOrders} onClick={() => group(false)}>
          {t('按单', 'Orders')}
        </button>
        <button aria-pressed={acrossOrders} onClick={() => group(true)}>
          {t('同菜汇总', 'Group dishes')}
        </button>
        <select
          aria-label={t('档口', 'Station')}
          value={station}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="">{t('全部授权档口', 'All authorized stations')}</option>
          {stations.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <select
          aria-label={t('显示状态', 'Filter')}
          value={filter}
          onChange={(e) => select(e.target.value)}
        >
          <option value="all">{t('全部进度', 'All progress')}</option>
          <option value="active">{t('制作未完成', 'Unfinished')}</option>
          <option value="warning">{t('预警', 'Warning')}</option>
          <option value="overdue">{t('超时', 'Overdue')}</option>
          <option value="notices">{t('改退', 'Changes & voids')}</option>
          <option value="attention">{t('提醒和超时', 'Alerts & changes')}</option>
          <option value="completed">{t('已完成', 'Completed')}</option>
        </select>
      </div>
      {banner}
      {data && !groups.length && <p>{t('没有符合条件的制作任务。', 'No matching kitchen tasks.')}</p>}
      <fieldset disabled={disabled} className="kb-grid">
        {groups.map((rows) => {
          const first = rows[0]!
          return (
            <article key={first.id}>
              <div className="id-row">
                <span className="badge">{first.station}</span>
                <strong>{first.body.code}</strong>
                <strong className="id-end">× {rows.length}</strong>
              </div>
              <h2>{details(first.body, english)}</h2>
              {rows.map((item) => (
                <Portion
                  key={item.id + '-' + item.version}
                  item={item}
                  session={session}
                  t={t}
                  english={english}
                  submit={submit}
                  now={data!.now}
                />
              ))}
            </article>
          )
        })}
      </fieldset>
    </div>
  )
}

function PrintTask({
  job,
  t,
  printers,
  submit,
}: {
  job: JobView
  t: Labels
  printers: string[]
  submit: (input: Print) => Promise<void>
}) {
  const [reason, note] = useState('')
  const [printer, target] = useState('')
  const { status, id, version } = job
  const names: Record<string, string> = {
    pending: t('待发', 'Queued'),
    sending: t('发送中', 'Sending'),
    unsent: t('明确未发', 'Not sent'),
    unknown: t('结果待查', 'Verify outcome'),
    expired: t('已过期', 'Expired'),
    submitted: t('已提交设备', 'Submitted'),
    resolved: t('已核实', 'Resolved'),
    stopped: t('已停发', 'Stopped'),
    manual: t('等待手动打印', 'Manual'),
  }
  const kinds: Record<string, string> = {
    receipt: t('收据', 'Receipt'),
    test: t('测试页', 'Test'),
    production: t('厨票', 'Kitchen'),
    change: t('改退票', 'Change'),
  }
  const alternate = printers.filter((p) => p !== job.printer)
  function action(step: Print['step'], label: string) {
    const needs = step === 'reroute' || step === 'issue' || step === 'copy'
    return (
      <button
        className="secondary"
        disabled={
          !reason.trim() ||
          (step === 'reroute' && !alternate.includes(printer)) ||
          (step === 'issue' && !printer && !printers.includes(job.printer))
        }
        onClick={() =>
          void submit({
            action: 'print',
            jobId: id,
            commandId: crypto.randomUUID(),
            version,
            step,
            reason: reason.trim(),
            ...(needs && printer ? { printer } : {}),
          })
        }
      >
        {label}
      </button>
    )
  }
  return (
    <details className="kb-job">
      <summary>
        <strong>
          {kinds[job.kind] ?? job.kind} · {job.printer || t('未指定设备', 'Unassigned')}
        </strong>
        <span>{new Date(job.created).toLocaleString()}</span>
        <b className={['expired', 'unsent', 'unknown'].includes(status) ? 'kb-warning' : 'badge'}>
          {names[status] ?? status}
        </b>
      </summary>
      <div className="kb-job-body">
        <div>
          <h3>{t('票面预览', 'Ticket preview')}</h3>
          <pre>{job.lines.join('\n')}</pre>
        </div>
        <div className="kb-log">
          <small>
            {t('任务', 'Job')} {id}
          </small>
          {job.original && (
            <small>
              {t('原票', 'Original')} {job.original}
            </small>
          )}
          <p>
            {job.detail === 'blocked'
              ? t(
                  '同一份餐品有更早的票据待核实，请先查看原票。',
                  'Check the earlier ticket for this item before sending.',
                )
              : job.detail}
          </p>
          {job.attempts.map((entry, i) => (
            <p key={i}>
              {new Date(entry.at).toLocaleString()} · {entry.event} · {entry.detail}
            </p>
          ))}
          {!['pending', 'sending'].includes(status) && (
            <>
              <p>
                {t(
                  '先确认纸张与制作进度，核实后记录原因。补打不会重做。',
                  'Check the paper and preparation status first. Record your findings. A copy does not start a remake.',
                )}
              </p>
              <label>
                {t('核实结果与原因', 'Findings and reason')}
                <input value={reason} maxLength={160} onChange={(e) => note(e.target.value)} />
              </label>
              {status !== 'unknown' && (
                <label>
                  {t('目标打印机', 'Target printer')}
                  <select value={printer} onChange={(e) => target(e.target.value)}>
                    <option value="">{t('原设备', 'Original device')}</option>
                    {printers.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <div className="id-row">
                {status === 'unknown' && action('verify', t('已核实未出纸', 'Verified no print'))}
                {['unsent', 'expired', 'unknown', 'stopped'].includes(status) &&
                  action('resolve', t('已人工处理', 'Mark resolved'))}
                {['unsent', 'expired'].includes(status) && action('reroute', t('转印', 'Reroute'))}
                {['submitted', 'resolved', 'stopped'].includes(status) &&
                  action('copy', t('补打', 'Print copy'))}
                {status === 'manual' && action('issue', t('打印收据', 'Print receipt'))}
              </div>
            </>
          )}
        </div>
      </div>
    </details>
  )
}
export function PrintConsole({
  token,
  t,
  initialExceptions = false,
}: Props & { initialExceptions?: boolean }) {
  const { data, banner, disabled, submit } = useLiveBoard<PrintBoard>(token, { action: 'jobs' }, t)
  const [target, choose] = useState('')
  const [exceptions, filter] = useState(initialExceptions)
  const printers = data?.printers ?? []
  const jobs =
    data?.jobs.filter(
      (job) => !exceptions || ['expired', 'unsent', 'unknown', 'stopped'].includes(job.status),
    ) ?? []
  return (
    <div className="kb-pane">
      <h1>{t('打印任务', 'Print jobs')}</h1>
      {banner}
      <fieldset disabled={disabled} className="kb-pane">
        <div className="id-row kb-toolbar">
          <button aria-pressed={!exceptions} onClick={() => filter(false)}>
            {t('全部票据', 'All tickets')}
          </button>
          <button aria-pressed={exceptions} onClick={() => filter(true)}>
            {t('异常待核实', 'Exceptions')}
          </button>
          <select
            aria-label={t('测试设备', 'Test printer')}
            value={target}
            onChange={(e) => choose(e.target.value)}
          >
            <option value="">{t('选择测试设备', 'Select test printer')}</option>
            {printers.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
          <button
            disabled={!printers.includes(target)}
            className="primary"
            onClick={() =>
              void submit({ action: 'testPrint', commandId: crypto.randomUUID(), printer: target })
            }
          >
            {t('打印测试页', 'Print test page')}
          </button>
        </div>
        <p>
          {t('设备接收后仍需核对实际出纸。', 'Check the paper even after the device accepts a job.')}
        </p>
        {data && !jobs.length && <p>{t('暂无对应票据', 'No matching tickets')}</p>}
        {jobs.map((job) => (
          <PrintTask
            job={job}
            key={job.id + '-' + job.version}
            submit={submit}
            printers={printers}
            t={t}
          />
        ))}
      </fieldset>
    </div>
  )
}
