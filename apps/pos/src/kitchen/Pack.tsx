import { useState } from 'react'
import type { EmployeeRole, PackBoard } from '@dinehalo/contracts'
import type { Labels } from '../identity/AccountForm.tsx'
import { useLiveBoard } from './live.tsx'
import './pack.css'

export function Pack({
  token,
  role,
  t,
  english,
}: {
  token: string
  role: EmployeeRole
  t: Labels
  english: boolean
}) {
  const [filter, show] = useState('')
  const [query, search] = useState('')
  const [confirm, setConfirm] = useState<PackBoard['orders'][number]>()
  const { data, banner, submit, disabled } = useLiveBoard<PackBoard>(token, { action: 'packing' }, t)
  const approve = role === 'owner' || role === 'manager' || role === 'expo'
  const register = role === 'owner' || role === 'manager' || role === 'cashier'
  const term = query.trim().replace(/^#/, '').toLowerCase()
  const orders =
    data?.orders.filter(
      (order) =>
        (!filter || order.mode === filter) &&
        (!term ||
          order.tableId?.toLowerCase().includes(term) ||
          String(order.pickup ?? '') === term ||
          order.orderId.toLowerCase().includes(term)),
    ) ?? []
  const modes = {
    table: t('堂食', 'Table'),
    toGo: t('打包自取', 'Takeout'),
    eatIn: t('店内快餐', 'Eat in'),
  }
  const progress = {
    pending: t('待制作', 'Pending'),
    started: t('制作中', 'In progress'),
    completed: t('已完成', 'Completed'),
    unknown: t('待核实纸票', 'Verify with station'),
    stopped: t('已停做', 'Stopped'),
  }
  return (
    <div className="kb-pane">
      <div className="kb-toolbar id-row">
        <h1>{t('出餐核对', 'Packing')}</h1>
        <select
          aria-label={t('出餐方式', 'Service')}
          value={filter}
          onChange={(e) => show(e.target.value)}
        >
          <option value="">{t('全部订单', 'All orders')}</option>
          {Object.entries(modes).map(([value, name]) => (
            <option key={value} value={value}>
              {name}
            </option>
          ))}
        </select>
        <label className="pack-search">
          <input
            type="search"
            value={query}
            onChange={(e) => search(e.target.value)}
            aria-label={t('查找订单', 'Find order')}
            placeholder={t('桌号、取餐号或订单号', 'Table, pickup or order number')}
          />
        </label>
        <span className="badge">
          {orders.length} {t('单', 'orders')}
        </span>
      </div>
      <p>
        {approve
          ? t(
              '核对每份餐品和做法。备好、收款与交付请由收银员在取餐台确认。',
              'Check each item and preparation. The cashier confirms readiness, payment and handoff at Pickup.',
            )
          : t(
              '仅查看核对进度。纯纸档口请先联系厨房再代录完成。',
              'View packing progress. Verify with paper-only stations before recording completion.',
            )}
      </p>
      {banner}
      {data && !orders.length && <p>{t('暂无符合条件的订单。', 'No matching orders.')}</p>}
      <fieldset disabled={disabled} className="kb-grid">
        {orders.map((order) => {
          const active = order.items.filter((item) => item.active)
          const takeout = order.mode === 'toGo'
          const count = active.filter((item) =>
            takeout ? item.checked : item.progress === 'completed',
          ).length
          const canPackOrder =
            takeout &&
            approve &&
            !order.missing &&
            active.length > 0 &&
            active.every((item) => item.progress === 'completed' && !item.notice) &&
            active.some((item) => !item.checked)
          return (
            <article key={order.orderId} className="pack-order">
              <div className="id-row">
                <h2>
                  {order.tableId ??
                    (order.pickup !== null ? '#' + order.pickup : order.orderId.slice(-7))}
                </h2>
                <span>{modes[order.mode]}</span>
                <span className="id-end">
                  {order.paid ? t('已付款', 'Paid') : t('未付清', 'Payment due')}
                </span>
              </div>
              <small>
                {t('订单', 'Order')} {order.orderId}
              </small>
              <div className="id-row">
                <b>
                  {takeout ? t('已核对', 'Checked') : t('已齐菜品', 'Finished')} {count} /{' '}
                  {active.length}
                </b>
                {takeout && (
                  <span className={order.eligible ? 'badge' : 'kb-warning'}>
                    {order.ready
                      ? t('已备好', 'Ready')
                      : order.eligible
                        ? t('可在取餐台标记备好', 'Can mark ready at Pickup')
                        : t('尚未齐备', 'Not ready')}
                  </span>
                )}
                {canPackOrder && (
                  <button className="primary" onClick={() => setConfirm(order)}>
                    {t('整单核对', 'Check order')}
                  </button>
                )}
                {!takeout && <span>{t('可分批出餐', 'Serve in batches')}</span>}
              </div>
              {order.missing > 0 && (
                <p className="kb-warning">
                  {t('另有待核实项目', 'Additional missing items')} · {order.missing} ·{' '}
                  {t(
                    '请核对未送、暂缓、待换和旧单。',
                    'Check unsent, held, replacement and legacy items.',
                  )}
                </p>
              )}
              {confirm?.orderId === order.orderId && (
                <div className="pack-confirm" role="dialog" aria-labelledby={'pack-' + order.orderId}>
                  <strong id={'pack-' + order.orderId}>
                    {t('确认整单核对', 'Confirm order check')} ·{' '}
                    {order.tableId ??
                      (order.pickup !== null ? '#' + order.pickup : order.orderId.slice(-7))}
                  </strong>
                  {active.map((item) => (
                    <p key={item.id}>
                      {item.body.code} · {english ? item.body.en : item.body.zh}
                      {[item.body.spec, ...item.body.options, ...item.body.modifiers, item.body.note]
                        .filter(Boolean)
                        .map((text) => ' · ' + text)
                        .join('')}
                    </p>
                  ))}
                  <div className="id-row">
                    <button
                      className="primary"
                      onClick={() => {
                        if (!confirm) return
                        const current = confirm
                        setConfirm(undefined)
                        void submit({
                          action: 'packOrder',
                          commandId: crypto.randomUUID(),
                          orderId: current.orderId,
                          version: current.version,
                        })
                      }}
                    >
                      {t('确认整单核对', 'Confirm order check')}
                    </button>
                    <button className="secondary" onClick={() => setConfirm(undefined)}>
                      {t('取消', 'Cancel')}
                    </button>
                  </div>
                </div>
              )}
              {order.items.map((item) => {
                const body = item.body
                const canCheck =
                  item.active && !item.notice && item.progress === 'completed' && !item.delivered
                return (
                  <div className="pack-line" key={item.id}>
                    <div>
                      <strong>
                        {body.code} · {english ? body.en : body.zh}
                      </strong>
                      <p>
                        {[body.spec, ...body.options, ...body.modifiers, body.note]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                      <small>
                        {item.station} · {item.component} · {t('份号', 'Portion')}{' '}
                        {item.portionId.slice(-7)}
                      </small>
                      <p>
                        {item.notice ? t('改退待处理', 'Change pending') : progress[item.progress]}
                        {item.checked &&
                          ' · ' + (takeout ? t('已核对', 'Checked') : t('已出餐', 'Served'))}
                      </p>
                    </div>
                    {approve && item.active && (
                      <button
                        className={item.checked ? 'secondary' : 'primary'}
                        disabled={!canCheck}
                        onClick={() =>
                          void submit({
                            action: 'pack',
                            commandId: crypto.randomUUID(),
                            workId: item.id,
                            version: item.version,
                            checked: !item.checked,
                          })
                        }
                      >
                        {takeout
                          ? item.checked
                            ? t('撤销核对', 'Uncheck')
                            : t('确认核对', 'Check item')
                          : item.checked
                            ? t('撤销出餐', 'Undo serving')
                            : t('确认出餐', 'Serve item')}
                      </button>
                    )}
                    {register &&
                      item.active &&
                      !item.notice &&
                      body.mode === 'paper' &&
                      ['unknown', 'started', 'pending'].includes(item.progress) && (
                        <button
                          className="secondary"
                          onClick={() =>
                            void submit({
                              action: 'work',
                              commandId: crypto.randomUUID(),
                              workId: item.id,
                              version: item.version,
                              step: 'complete',
                            })
                          }
                        >
                          {t('已向档口核实，代录完成', 'Verified with station · Complete')}
                        </button>
                      )}
                  </div>
                )
              })}
            </article>
          )
        })}
      </fieldset>
    </div>
  )
}
