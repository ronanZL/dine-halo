import { t as translate } from './translate.ts'
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowRight, Check, Printer, ReceiptText } from 'lucide-react'
import { stamp } from './preferences.ts'
import { money } from './ui.tsx'
import type { Shift } from './M8.tsx'
import { M8Money } from './M8Money.tsx'
import { parseUSD } from './m8-money.ts'
import './m8-handover.css'

type Props = {
  zone?: string | undefined
  simulation?: boolean | undefined
  shift: Shift
  employees: { id: string; name: string }[]
  me: string
  manager: boolean
  busy: boolean
  pending?: string[] | undefined
  submit: (action: string, extra: Record<string, unknown>) => Promise<void>
  close: () => void
  openNext?: (() => void) | undefined
}
type Command = { action: string; title: string; description: string; data: Record<string, unknown> }
const steps = ['交班检查', '现金清点', '差异处理', '签字交接', '完成']
const stages = ['active', 'counting', 'review', 'handoff', 'done']
const values = [10000, 5000, 2000, 1000, 500, 200, 100, 50, 25, 10, 5, 1]
const usd = (n: number) => (n < 0 ? '−' : '') + money(Math.abs(n))

export function M8Handover(props: Props) {
  const s = props.shift
  // Recreate fields on a server-confirmed transition, including first count → recount.
  return <Wizard key={[s.id, s.stage, s.counts.length, s.signed, props.me].join('/')} {...props} />
}

function Wizard({
  shift: s,
  zone,
  simulation,
  employees,
  me,
  manager,
  busy,
  pending = [],
  submit,
  close,
  openNext,
}: Props) {
  const time = (v?: string) => (v ? (zone ? stamp(v, zone) : v) : '—')
  const [method, setMethod] = useState<'amount' | 'notes'>('amount')
  const [amount, setAmount] = useState('')
  const [notes, setNotes] = useState<Record<number, string>>({})
  const [reason, setReason] = useState('')
  const [owner, setOwner] = useState(me)
  const [deadline, setDeadline] = useState('')
  const [confirm, setConfirm] = useState<Command>()
  const name = (id: string) =>
    employees.find((e) => e.id === id)?.name ?? (id === me ? translate('本人') : id)
  const index = stages.indexOf(s.stage)
  const blind = s.blind && !s.counts.length
  const recount = s.counts.length > 0
  const quantities = values
    .filter((value) => notes[value])
    .map((value) => ({ value, count: Number(notes[value]) }))
  const sum = quantities.reduce((n, item) => n + item.value * item.count, 0)
  const valid =
    method === 'amount' ? parseUSD(amount) : quantities.length && sum <= 999999999 ? sum : undefined
  const issue = !!s.difference || !!pending.length
  const signature = s.signed ? translate('接班人确认') : translate('交班人签字')
  const allowed = s.signed ? s.mode === 'shared' || me !== s.signed : s.owner === me
  const report = (
    <div className="handover-report">
      <div>
        <b>{translate('钱箱')}</b>
        <span>{s.account}</span>
      </div>
      <div>
        <b>{translate('交班人')}</b>
        <span>{name(s.owner)}</span>
      </div>
      {s.opened && (
        <div>
          <b>{translate('开班时间')}</b>
          <span>{time(s.opened)}</span>
        </div>
      )}
      {blind ? (
        <p>{translate('盲点 · 请按钱箱中的实际现金清点，提交后才能核对差异。')}</p>
      ) : (
        <>
          {s.expected !== undefined && (
            <div>
              {translate('理论')} {usd(s.expected)}
            </div>
          )}
          {s.counts.map((entry, i) => (
            <div key={i}>
              <b>
                {i ? translate('复点') : translate('实点')} {usd(entry.amount)}
              </b>
              <span>
                {name(entry.actor)} · {time(entry.at)}
              </span>
            </div>
          ))}
          {s.difference != null && (
            <div className={s.difference ? 'handover-diff' : ''}>
              {translate('差异')} {usd(s.difference)}
            </div>
          )}
        </>
      )}
      {s.review?.reason && (
        <p>
          {s.review.reason} · {name(s.review.owner)} · {s.review.deadline}
        </p>
      )}
      {s.signed && (
        <div>
          {translate('交班签字 ·')} {name(s.signed)}
        </div>
      )}
      {s.accepted && (
        <div>
          {translate('接班确认 ·')} {name(s.accepted)}
        </div>
      )}
      {s.closed && (
        <div>
          {translate('完成时间 ·')} {time(s.closed)}
        </div>
      )}
    </div>
  )
  function ask(
    action: string,
    title: string,
    description: string,
    data: Record<string, unknown> = {},
    disabled = false,
  ) {
    return (
      <button
        type="button"
        className="handover-primary"
        disabled={busy || disabled}
        onClick={() => setConfirm({ action, title, description, data })}
      >
        {translate(title)}
        <ArrowRight aria-hidden size={18} />
      </button>
    )
  }
  const waiting = !blind && pending.length > 0 && index < 4 && (
    <p className="handover-warning">
      {translate('待查款')} {pending.length} {translate('笔 · 交班后仍须逐笔核对，未查清前不能日结。')}
      {pending.join('、')}
    </p>
  )
  return (
    <div className="m8-handover">
      <div className="handover-head">
        <h2>
          {translate('钱箱交班 ·')} {s.account}
        </h2>
        <button
          type="button"
          disabled={busy || (blind && index === 1 && me === s.owner)}
          onClick={close}
        >
          {translate('返回钱箱')}{' '}
        </button>
      </div>
      <ol aria-label={translate('交班进度')}>
        {steps.map((label, i) => (
          <li
            key={translate(label)}
            aria-current={i === index ? 'step' : undefined}
            className={i < index ? 'passed' : ''}
          >
            <span>{i < index ? <Check aria-hidden size={16} /> : i + 1}</span>
            {label}
          </li>
        ))}
      </ol>
      <div className="handover-body">
        <aside>
          {report}
          {waiting}
        </aside>
        <div className="handover-step">
          {confirm ? (
            <div role="group" aria-label={translate('提交前核对')}>
              <h3>{translate(confirm.title)}</h3>
              <p>
                {translate('钱箱')} {s.account} {translate('· 操作人')} {name(me)}
              </p>
              <p>{confirm.description}</p>
              <div className="handover-actions">
                <button disabled={busy} type="button" onClick={() => setConfirm(undefined)}>
                  {translate('返回核对')}{' '}
                </button>
                <button
                  type="button"
                  className="handover-primary"
                  disabled={busy}
                  onClick={() => {
                    setConfirm(undefined)
                    void submit(confirm.action, confirm.data)
                  }}
                >
                  {translate('确认提交')}{' '}
                </button>
              </div>
            </div>
          ) : (
            <>
              {index === 0 && (
                <>
                  <h3>{translate('交班检查')}</h3>
                  <p>
                    {translate(
                      '核对钱箱和责任人，确认已停止使用本班次收款。开始清点后，本班次不能继续收款。',
                    )}
                  </p>
                  <p>
                    {s.mode === 'shared'
                      ? translate('共享钱箱，可由本人接班。')
                      : translate('双人交接，交班签字后请由另一位员工登录确认。')}
                  </p>
                  {ask(
                    'counting',
                    '结束收款并清点',
                    translate('确认停止本班次收款，进入现金清点。'),
                    {},
                    !manager && me !== s.owner,
                  )}
                </>
              )}
              {index === 1 && (
                <>
                  <h3>{recount ? translate('复点现金') : translate('现金清点')}</h3>
                  {me !== s.owner ? (
                    <p>
                      {translate('请由')} {name(s.owner)} {translate('登录后清点。')}
                    </p>
                  ) : (
                    <>
                      {recount && (
                        <p>{translate('首次清点存在差异，已保留原记录。请重新清点全部现金。')}</p>
                      )}
                      <div className="handover-actions">
                        {(['amount', 'notes'] as const).map((m) => (
                          <button
                            type="button"
                            key={m}
                            aria-pressed={m === method}
                            onClick={() => setMethod(m)}
                          >
                            {m === 'amount' ? translate('按总额') : translate('按面额')}
                          </button>
                        ))}
                      </div>
                      {method === 'amount' ? (
                        <M8Money
                          label={recount ? translate('复点金额') : translate('实点金额')}
                          value={amount}
                          onChange={setAmount}
                          disabled={busy}
                        />
                      ) : (
                        <>
                          <div className="handover-notes">
                            {values.map((v) => (
                              <label key={v}>
                                {money(v)}
                                <input
                                  aria-label={money(v) + translate(' 数量')}
                                  placeholder="0"
                                  inputMode="numeric"
                                  value={notes[v] ?? ''}
                                  disabled={busy}
                                  onChange={(e) => {
                                    const text = e.target.value
                                    if (/^\d{0,7}$/.test(text)) setNotes({ ...notes, [v]: text })
                                  }}
                                />
                              </label>
                            ))}
                          </div>
                          <p>
                            {translate('合计')} {usd(sum)}
                            {sum > 999999999 ? translate(' · 金额超限') : ''}
                          </p>
                        </>
                      )}
                      {ask(
                        'count',
                        recount ? translate('提交复点') : translate('提交实点'),
                        translate('本次清点 ') +
                          usd(valid ?? 0) +
                          (method === 'notes'
                            ? ' · ' + quantities.map((q) => money(q.value) + ' × ' + q.count).join('，')
                            : ''),
                        method === 'amount' ? { amount: valid } : { notes: quantities },
                        valid === undefined,
                      )}
                    </>
                  )}
                </>
              )}
              {index === 2 && (
                <>
                  <h3>{translate('差异处理')}</h3>
                  {!manager ? (
                    <p>{translate('请切换经理或店主账号核实清点记录。')}</p>
                  ) : (
                    <>
                      {issue ? (
                        <div className="handover-review">
                          <label>
                            {translate('差异说明')}{' '}
                            <input
                              value={reason}
                              maxLength={160}
                              onChange={(e) => setReason(e.target.value)}
                            />
                          </label>
                          <label>
                            {translate('跟进人')}{' '}
                            <select value={owner} onChange={(e) => setOwner(e.target.value)}>
                              {employees.map((e) => (
                                <option value={e.id} key={e.id}>
                                  {e.name}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label>
                            {translate('跟进期限')}{' '}
                            <input
                              type="date"
                              value={deadline}
                              onChange={(e) => setDeadline(e.target.value)}
                            />
                          </label>
                        </div>
                      ) : (
                        <p>{translate('账实相符，无待查款。核对清点结果后继续签字。')}</p>
                      )}
                      {ask(
                        'review',
                        '经理复核',
                        issue
                          ? reason + ' · ' + name(owner) + ' · ' + deadline
                          : translate('核实本次清点无差异。'),
                        issue ? { reason: reason.trim(), owner, deadline } : {},
                        issue && (!reason.trim() || !owner || !deadline),
                      )}
                    </>
                  )}
                </>
              )}
              {index === 3 && (
                <>
                  <h3>{translate('签字交接')}</h3>
                  <p>
                    {s.signed
                      ? translate('交班人已签字，请核对实物、现金和遗留事项。')
                      : translate('交班人核实清点和复核记录后，请本人确认签字。')}
                  </p>
                  {!allowed && (
                    <p>
                      {s.signed
                        ? translate('请切换至另一位员工账号接班。')
                        : translate('请切换至交班人账号签字。')}
                    </p>
                  )}
                  {ask(
                    s.signed ? 'accept' : 'sign',
                    signature,
                    s.signed
                      ? translate('确认已接收钱箱及遗留事项，完成交接。')
                      : translate('确认以上清点记录无误，以本人身份签字。'),
                    {},
                    !allowed,
                  )}
                </>
              )}
              {index === 4 && (
                <>
                  <ReceiptText aria-hidden size={34} />
                  <h3>{translate('交班完成')}</h3>
                  {s.review?.reason && (
                    <p className="handover-warning">
                      {translate('待跟进 ·')} {s.review.reason}
                      <br />
                      {name(s.review.owner)} · {s.review.deadline}
                    </p>
                  )}
                  <p>
                    {s.account} {translate('· 已交接')} {s.closed && time(s.closed)}
                  </p>
                  <div className="handover-actions">
                    <button type="button" onClick={() => window.print()}>
                      <Printer aria-hidden size={18} />
                      {translate('打印交班报告')}{' '}
                    </button>
                    {manager && openNext && (
                      <button type="button" className="handover-primary" onClick={openNext}>
                        {translate('开下一班')}{' '}
                      </button>
                    )}
                  </div>
                  {createPortal(
                    <div className="m8-print-only">
                      <h1>
                        {simulation ? translate('模拟门店 · ') : ''}
                        {translate('交班报告')}
                      </h1>
                      <p>USD · {zone ?? 'UTC'}</p>
                      <p>
                        {translate('班次')} {s.id} · {s.terminal}
                      </p>
                      {report}
                    </div>,
                    document.body,
                  )}
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
