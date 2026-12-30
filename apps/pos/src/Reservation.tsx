import { t as translate } from './translate.ts'
import { useEffect, useState } from 'react'
import { businessDate, resolveMinute, localMinute } from '@dinehalo/domain-primitives'
import type { Reservation, OrderView, Collection } from '@dinehalo/contracts'
import { normalizePhone, messages } from '@dinehalo/contracts'
import { contact } from './Contact.tsx'
import type { Store } from './api.ts'
import { stamp } from './preferences.ts'
import { Modal, money } from './ui.tsx'
export const displayDue = (c: Collection) => (c.due ? stamp(c.due, c.zone) : translate('现场外带'))
export function ReservationForm({
  api,
  initial,
  order,
  close,
  save,
}: {
  api: Store
  initial: Reservation | undefined
  order?: OrderView
  close: () => void
  save: (r: Reservation) => void
}) {
  const state = api.state!
  const { zone, cutoff } = state.store
  const [name, setName] = useState(initial?.name ?? '')
  const [source, setSource] = useState<Reservation['source']>(
    order?.collection?.source ?? initial?.source ?? 'counter',
  )
  const [phone, setPhone] = useState('')
  const [remove, clear] = useState(false)
  const [busy, wait] = useState(false)
  const [failure, report] = useState('')
  const enabled = state.capabilities?.contacts
  const existing = initial?.token || order?.collection?.contact
  const keep = !!existing && !phone && !remove
  const [due, setDue] = useState(initial?.due ?? '')
  const [discard, ask] = useState(false)
  const [original] = useState(order?.version)
  const stale = order && original !== order.version
  const date = resolveMinute(due, zone)
  const digits = normalizePhone(phone)
  const issue = stale
    ? '订单已更新，请关闭后重新打开'
    : !name.trim()
      ? '请填写取餐名'
      : name.replace(/\D/g, '').length > 4
        ? '请勿在取餐名中填写电话'
        : !enabled && (phone || (source === 'phone' && !keep))
          ? '门店服务暂不支持完整号码，请核对版本或密钥'
          : phone && !digits
            ? '请填写完整北美电话号码（10 位，可带 +1）'
            : source === 'phone' && !keep && !digits
              ? '电话预约须填写完整号码'
              : !date ||
                  date.getTime() <= Date.now() ||
                  businessDate(date, zone, cutoff) !== state.days.find((d) => !d.closed)?.date
                ? '请选择本营业日内未来的有效取餐时间'
                : ''
  const dirty =
    name !== (initial?.name ?? '') ||
    !!phone ||
    remove ||
    due !== (initial?.due ?? '') ||
    source !== (initial?.source ?? 'counter')
  useEffect(() => {
    if (!dirty || stale) return
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty, stale])
  async function submit() {
    if (issue || busy) return
    wait(true)
    report('')
    try {
      const base = { name: name.trim(), source, due }
      if (digits) {
        const result = await contact({ terminal: api.terminal, action: 'seal', phone: digits }, api)
        if (!result.token) {
          report(messages[result.error ?? 'CONTACT_UNAVAILABLE'])
          return
        }
        await save({ ...base, token: result.token, tail: digits.slice(-4) })
      } else if (keep && initial?.tail)
        await save({
          ...base,
          tail: initial.tail,
          ...(initial.token ? { token: initial.token } : { keepContact: true }),
        })
      else await save(base)
    } finally {
      wait(false)
    }
  }
  function leave() {
    if (busy) return
    if (dirty && !stale) ask(!discard)
    else close()
  }
  return (
    <Modal api={api} title={translate(order ? '修改自取预约' : '预约自取 · Pick Up')} close={leave}>
      {discard ? (
        <>
          <p className="my-5">{translate('放弃未保存的预约资料？')}</p>
          <div className="row">
            <button className="secondary" onClick={() => ask(false)}>
              {translate('继续填写')}
            </button>
            <button className="danger" onClick={close}>
              {translate('放弃资料')}
            </button>
          </div>
        </>
      ) : (
        <div className="booking">
          <div className="flex gap-2">
            {(['counter', 'phone'] as const).map((s) => (
              <button
                key={s}
                className={source === s ? 'primary' : 'secondary'}
                aria-pressed={source === s}
                disabled={!!order && s !== source}
                onClick={() => setSource(s)}
              >
                {translate(s === 'phone' ? '电话预约' : '柜台预约')}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label>
              {translate('取餐名')}
              <input
                autoComplete="off"
                maxLength={40}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label>
              {translate(source === 'phone' ? '电话（必填）' : '电话（选填）')}
              <input
                type="tel"
                disabled={!enabled || busy}
                placeholder={translate(keep ? '保留尾号 ' + initial?.tail : '(212) 555-0138')}
                autoComplete="off"
                maxLength={24}
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
              />
            </label>
          </div>
          <small>
            {translate(
              enabled
                ? '请输入虚构北美号码。完整号码加密保存，查看和复制需批准。'
                : '门店服务暂不支持录入号码，请升级服务或检查密钥。',
            )}
          </small>
          {existing && source === 'counter' && !phone && (
            <button className="secondary" onClick={() => clear(!remove)}>
              {translate(remove ? '保留原号码' : '移除原号码')}
            </button>
          )}
          {failure && <p role="alert">{translate(failure)}</p>}
          <label>
            {translate('预计取餐时间 ·')} {zone}
            <input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} />
          </label>
          <div className="flex gap-2">
            {[15, 20, 30, 45].map((n) => (
              <button
                key={n}
                className="secondary flex-1"
                onClick={() => setDue(localMinute(new Date(Date.now() + n * 60000), zone))}
              >
                {n} {translate('分钟')}
              </button>
            ))}
          </div>
          {order ? (
            <p>
              {translate('保留取餐号与做法 · 包装费 $0.00 · 总额')} {money(order.total)}{' '}
              {translate('· 差额 $0.00')}
            </p>
          ) : (
            <p>{translate('加入第一份菜时建单并生成取餐号。')}</p>
          )}
          {issue && <p className="warning">{translate(issue)}</p>}
          <div className="row">
            <button className="secondary" onClick={leave}>
              {translate('取消')}
            </button>
            <button
              className="primary"
              disabled={busy || !!issue || api.busy || api.offline || !!api.uncertain}
              onClick={() => void submit()}
            >
              {translate('保存预约资料')}
            </button>
          </div>
        </div>
      )}
    </Modal>
  )
}
