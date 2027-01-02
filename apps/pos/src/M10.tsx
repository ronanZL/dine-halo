import { t as translate } from './translate.ts'
import { useState, useEffect, useRef } from 'react'
import { messages, type ErrorCode } from '@dinehalo/contracts'
import type { Store } from './api.ts'
import { money, useNav, Feedback } from './ui.tsx'
import { ContactButton, usePhoneSearch } from './Contact.tsx'
import { primaryName, stamp } from './preferences.ts'
import { cashValue } from './Collections.tsx'
import { local } from './payments.ts'
import './m10.css'
type Board = {
  config: { zips: string[]; minimum: number; fee: number }
  paused: string[]
  drivers: { id: string; name: string }[]
  routes: {
    orderId: string
    state: string
    driver: string | null
    receipt: string | null
    fee: number
    version: number
    zip: string
  }[]
  inbox: {
    key: string
    status: string
    platform: string
    ref: string
    orderId: string | null
    total: number
    principal: number | null
    paymentId: string | null
    fee: number
  }[]
  history: { action: string; at: string; actor: string; target: string; detail: string }[]
}
type Line = { code: string; revision: number; choices: string[] }
type Input = { action: string; commandId: string } & Record<string, unknown>
export function M10({
  api,
  close,
  delivery,
  web,
}: {
  delivery?: boolean
  web?: boolean
  api: Store
  close: () => void
}) {
  const state = api.state!
  const station = api.station!
  const [board, set] = useState<Board>()
  const [source, filter] = useState(web ? 'web' : delivery ? '' : 'platform')
  const [phase, choose] = useState('')
  const [query, search] = useState('')
  const [message, notify] = useState('')
  const [busy, wait] = useState(false)
  const lock = useRef(false)
  const receiveForm = useRef<HTMLFormElement>(null)
  const notice = useRef<HTMLDivElement>(null)
  const [unknown, retry] = useState<Input>()
  const [show, reveal] = useState<{ orderId: string; address: string }>()
  const [items, fill] = useState<Line[]>([])
  const [target, select] = useState('')
  const [code, dish] = useState('')
  const offer = state.menu.find((o) => o.code === code)
  const go = useNav((s) => s.go)
  const phone = usePhoneSearch(query, api)
  const sources: Record<string, string> = {
    counter: local('柜台', 'Counter'),
    phone: local('电话', 'Phone'),
    platform: local('平台', 'Platform'),
    web: local('网页', 'Web'),
  }
  const stages: Record<string, string> = {
    waiting: '待派',
    assigned: '已派',
    departed: '已出发',
    failed: '送达失败',
    delivered: '已送达',
    received: '待接单',
    accepted: '已接单',
    refundPending: '待平台退款',
    refunded: '平台已退款',
  }
  const request = async (payload: object) =>
    station.access('/api/m10', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(7000),
    })
  useEffect(() => {
    let ended = false
    async function load() {
      try {
        const r = await request({ action: 'board' })
        if (!r.ok) throw Error()
        const b = await r.json()
        if (!ended) set(b)
      } catch {
        if (!ended) notify(translate('工作台读取失败，请刷新'))
      }
    }
    void load()
    const timer = setInterval(() => void load(), 5000)
    return () => {
      ended = true
      clearInterval(timer)
    }
  }, [station.session.employeeId])
  useEffect(() => {
    if (show) {
      const timer = setTimeout(() => reveal(undefined), 15000)
      return () => clearTimeout(timer)
    }
  }, [show])
  useEffect(() => {
    if (message) notice.current?.scrollIntoView({ block: 'nearest' })
  }, [message])
  async function run(action: string, fields: object = {}) {
    if (lock.current || api.offline) return
    lock.current = true
    wait(true)
    notify('')
    reveal(undefined)
    const payload = unknown ?? { action, ...fields, commandId: crypto.randomUUID() }
    try {
      const res = await request(payload)
      if (res.status >= 500) throw Error()
      const result = await res.json()
      retry(undefined)
      if (!res.ok) {
        const code = result.error?.code ?? result.error
        notify(
          result.error === 'MENU_CHANGED'
            ? translate('请核对商品、价格及经理差额确认')
            : payload.action === 'receive' && code === 'COMMAND_MISMATCH'
              ? translate('同一平台单号已登记，但金额或凭据不同，请核对')
              : translate('未执行 · ') +
                translate(
                  typeof code === 'string' && code in messages
                    ? messages[code as ErrorCode]
                    : String(code ?? res.status),
                ),
        )
        return
      }
      if (payload.action === 'address')
        reveal({ orderId: String(payload.orderId), address: result.address })
      else if (payload.action === 'receive') {
        receiveForm.current?.reset()
        notify(
          result.duplicate
            ? translate('该平台单已登记，未重复建单')
            : translate('已登记来单，请映射餐品'),
        )
      } else notify(result.pickup ? translate('已接单 · #') + result.pickup : translate('操作成功'))
      if (payload.action === 'accept') {
        fill([])
        select('')
      }
      const updated = await request({ action: 'board' }).catch(() => undefined)
      if (updated?.ok) set(await updated.json())
      await api.refresh()
    } catch {
      if (action !== 'address') retry(payload)
      notify(translate('结果待查，请核对原操作'))
    } finally {
      lock.current = false
      wait(false)
    }
  }
  const selected = board?.inbox.find((i) => i.key === target)
  const active = state.orders
    .filter((o) => o.collection?.queued && !o.collection.collected && o.status !== 'cancelled')
    .sort((a, b) => (a.collection?.due ?? '').localeCompare(b.collection?.due ?? ''))
  return (
    <div className="m10">
      {!web && <Feedback api={api} />}
      {(message || unknown) && (
        <div className="m10-notice" ref={notice}>
          {message && <p role="status">{message}</p>}
          {unknown && (
            <button
              className="primary"
              disabled={busy || api.offline}
              onClick={() => void run(unknown.action)}
            >
              {translate('核对原操作')}{' '}
            </button>
          )}
        </div>
      )}
      {board && (
        <fieldset disabled={busy || api.busy || api.offline || !!api.uncertain || !!unknown}>
          {station.manager && !web && (
            <details>
              <summary>{translate('渠道开关与配送范围')}</summary>
              {Object.entries(sources)
                .filter(([key]) => key !== 'web')
                .map(([key, label]) => (
                  <button
                    key={key}
                    className="secondary"
                    onClick={() =>
                      void run('pause', { source: key, paused: !board.paused.includes(key) })
                    }
                  >
                    {translate(label)} ·{' '}
                    {board.paused.includes(key) ? translate('恢复接单') : translate('暂停接单')}
                  </button>
                ))}
              <form
                key={JSON.stringify(board.config)}
                onSubmit={(e) => {
                  e.preventDefault()
                  const v = new FormData(e.currentTarget)
                  void run('configure', {
                    zips: String(v.get('zips'))
                      .split(/[,\s]+/)
                      .filter(Boolean),
                    minimum: cashValue(String(v.get('min'))),
                    fee: cashValue(String(v.get('fee'))),
                  })
                }}
              >
                <label>
                  {translate('邮编，留空关闭配送')}{' '}
                  <input name="zips" defaultValue={board.config.zips.join(',')} />
                </label>
                <label>
                  {translate('起送额 $')}
                  <input name="min" defaultValue={board.config.minimum / 100} />
                </label>
                <label>
                  {translate('固定配送费 $')}
                  <input name="fee" defaultValue={board.config.fee / 100} />
                </label>
                <button className="primary">{translate('保存配送设置')}</button>
              </form>
            </details>
          )}
          <details hidden={delivery || web}>
            <summary>{translate('手录平台已付单')}</summary>
            <form
              ref={receiveForm}
              onSubmit={(e) => {
                e.preventDefault()
                const v = new FormData(e.currentTarget)
                void run('receive', {
                  platform: v.get('platform'),
                  ref: v.get('ref'),
                  proof: v.get('proof'),
                  total: cashValue(String(v.get('total'))),
                })
              }}
            >
              <label>
                {translate('平台代码')} <input required name="platform" pattern="[a-zA-Z0-9_\-]+" />
              </label>
              <label>
                {translate('外部单号')} <input required name="ref" />
              </label>
              <label>
                {translate('外部实付 $')}
                <input required name="total" inputMode="decimal" />
              </label>
              <label>
                {translate('付款凭据编号')} <input required name="proof" />
              </label>
              <button className="primary">{translate('登记来单')}</button>
            </form>
          </details>
          {board.inbox
            .filter((x) => !delivery && !web && x.status !== 'accepted' && x.status !== 'refunded')
            .map((x) => (
              <article key={x.key}>
                <b>
                  {x.platform} · {x.ref} · {money(x.total)} · {translate(stages[x.status])}
                </b>
                {x.status === 'received' && (
                  <button
                    className="secondary"
                    onClick={() => {
                      select(x.key)
                      fill([])
                    }}
                  >
                    {translate('映射餐品')}{' '}
                  </button>
                )}
                {station.manager && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault()
                      const v = new FormData(e.currentTarget).get('proof')
                      void (x.status === 'received'
                        ? run('reject', { key: x.key, reason: v })
                        : run('refund', { key: x.key, proof: v }))
                    }}
                  >
                    <input
                      required
                      name="proof"
                      placeholder={
                        x.status === 'received' ? translate('拒单原因') : translate('外部退款凭据')
                      }
                    />
                    <button className="secondary">
                      {x.status === 'received' ? translate('拒单待外退') : translate('核实平台退款')}
                    </button>
                  </form>
                )}
              </article>
            ))}
          {selected?.status === 'received' && (
            <article>
              <h3>
                {translate('仅映射本单 ·')} {selected.ref}
              </h3>
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  if (!offer) return
                  const v = new FormData(e.currentTarget)
                  fill([
                    ...items,
                    {
                      code: offer.code,
                      revision: offer.revision,
                      choices: offer.groups.map((g) => String(v.get(g.id))),
                    },
                  ])
                }}
              >
                <select required value={code} onChange={(e) => dish(e.target.value)}>
                  <option value="">{translate('选择菜品')}</option>
                  {state.menu.map((m) => (
                    <option key={m.code} value={m.code}>
                      {m.code} · {primaryName(m)}
                    </option>
                  ))}
                </select>
                {offer?.groups.map((g) => (
                  <label key={g.id}>
                    {g.zh}
                    <select name={g.id}>
                      {g.options.map((o) => (
                        <option key={o.id} value={o.id}>
                          {primaryName(o)}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
                <button className="secondary">{translate('加入一份')}</button>
              </form>
              {items.map((l, i) => (
                <button key={i} onClick={() => fill(items.filter((_, j) => j !== i))}>
                  {l.code} · {l.choices.join(' / ')} ×
                </button>
              ))}
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  void run('accept', {
                    key: target,
                    lines: items,
                    reason: new FormData(e.currentTarget).get('reason') ?? '',
                  })
                }}
              >
                {station.manager && (
                  <label>
                    {translate('如有差额，填写顾客确认依据')} <input name="reason" />
                  </label>
                )}
                <button className="primary" disabled={!items.length}>
                  {translate('接单并送厨')}{' '}
                </button>
              </form>
            </article>
          )}
          <div className="flex flex-wrap gap-3">
            <input
              placeholder={translate('取餐号、外单号、姓名或电话')}
              value={query}
              onChange={(e) => search(e.target.value)}
            />
            {!web && (
              <select value={source} onChange={(e) => filter(e.target.value)}>
                <option value="">{translate('全部来源')}</option>
                {Object.entries(sources).map(([key, label]) => (
                  <option key={key} value={key}>
                    {translate(label)}
                  </option>
                ))}
              </select>
            )}
            <select value={phase} onChange={(e) => choose(e.target.value)}>
              {['', '已付', '未付', '已备好', '未备好', '待派', '送达失败', '已超时'].map((p) => (
                <option key={p} value={p}>
                  {translate(p || '全部状态')}
                </option>
              ))}
            </select>
          </div>
          {active.map((o) => {
            const c = o.collection!
            const route = board.routes.find((d) => d.orderId === o.id)
            const external = board.inbox.find((x) => x.orderId === o.id)
            const key = external ? (external.platform === 'web' ? 'web' : 'platform') : c.source
            const paid = o.status === 'paid'
            const flags = [
              paid ? '已付' : '未付',
              c.ready ? '已备好' : '未备好',
              route ? stages[route.state] : '自取',
              c.due && Date.parse(c.due) < Date.now() ? '已超时' : '',
            ].filter(Boolean)
            if (
              (source && source !== key) ||
              (phase && !flags.includes(phase)) ||
              (query &&
                !phone?.ids.includes(o.id) &&
                ![o.pickup, c.name, external?.ref].some((x) => String(x ?? '').includes(query)))
            )
              return null
            const ref = { orderId: o.id, version: o.version }
            const trip = { orderId: o.id, version: route?.version }
            const assigned = route?.driver === api.actor
            return (
              <article key={o.id}>
                <h3>
                  #{o.pickup} · {translate(sources[key])} {external?.ref} · {c.name} ·{' '}
                  {flags.map((f) => translate(f)).join(' / ')}
                </h3>
                <p>
                  {c.due ? stamp(c.due, c.zone) : translate('尽快')} · {money(o.check?.due ?? 0)}{' '}
                  {external?.paymentId &&
                    translate(' · 外部已付 ') +
                      money(external.total) +
                      translate(' · 差额 ') +
                      ((external.total - (external.principal ?? 0) - external.fee) / 100).toFixed(2)}
                </p>
                <ContactButton api={api} order={o} />
                {!paid && (
                  <button
                    className="secondary"
                    onClick={() => {
                      go('floor', o.id)
                      close()
                    }}
                  >
                    {translate('点餐与收款')}{' '}
                  </button>
                )}
                <button
                  className="secondary"
                  onClick={() => {
                    go('pickup')
                    close()
                  }}
                >
                  {translate('备好与核销')}{' '}
                </button>
                {!external && !route && (
                  <details>
                    <summary>{translate('修改预约或配送')}</summary>
                    <form
                      onSubmit={(e) => {
                        e.preventDefault()
                        const v = new FormData(e.currentTarget)
                        void run('change', { ...ref, name: v.get('name'), due: v.get('due') })
                      }}
                    >
                      <label>
                        {translate('取餐人')} <input required name="name" defaultValue={c.name ?? ''} />
                      </label>
                      <label>
                        {translate('门店当地时间')} <input type="datetime-local" required name="due" />
                      </label>
                      <button className="secondary">{translate('更新预约')}</button>
                    </form>
                    {key === 'phone' && !!board.config.zips.length && (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault()
                          const v = new FormData(e.currentTarget)
                          void run('delivery', { ...ref, address: v.get('address'), zip: v.get('zip') })
                        }}
                      >
                        <input
                          name="address"
                          placeholder={translate('街道及门牌号')}
                          required
                          maxLength={120}
                        />
                        <input name="zip" placeholder={translate('邮编')} required maxLength={5} />
                        <button className="secondary">
                          {translate('改配送 ·')} {money(board.config.fee)}
                        </button>
                      </form>
                    )}
                  </details>
                )}
                {route && (
                  <>
                    <p>
                      {translate('配送 ·')} {route.zip} ·{' '}
                      {board.drivers.find((d) => d.id === route.driver)?.name ?? translate('待指派')} ·{' '}
                      {money(route.fee)}
                    </p>
                    {station.manager && route.state !== 'departed' && (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault()
                          void run('assign', {
                            ...trip,
                            driver: new FormData(e.currentTarget).get('driver'),
                          })
                        }}
                      >
                        <select required name="driver">
                          {board.drivers.map((d) => (
                            <option key={d.id} value={d.id}>
                              {d.name}
                            </option>
                          ))}
                        </select>
                        <button className="secondary">{translate('指派配送')}</button>
                      </form>
                    )}
                    {assigned && ['assigned', 'departed'].includes(route.state) && (
                      <>
                        <button className="secondary" onClick={() => void run('address', trip)}>
                          {translate('查看地址')}{' '}
                        </button>
                        {show?.orderId === o.id && <b>{show.address}</b>}
                        {route.state === 'assigned' ? (
                          <button
                            className="secondary"
                            disabled={!c.ready}
                            onClick={() => void run('depart', trip)}
                          >
                            {translate('确认出发')}{' '}
                          </button>
                        ) : (
                          <>
                            <form
                              onSubmit={(e) => {
                                e.preventDefault()
                                void run('failed', {
                                  ...trip,
                                  reason: new FormData(e.currentTarget).get('reason'),
                                })
                              }}
                            >
                              <input required name="reason" placeholder={translate('未送达原因')} />
                              <button className="secondary">{translate('送达失败')}</button>
                            </form>
                            <form
                              onSubmit={(e) => {
                                e.preventDefault()
                                const v = new FormData(e.currentTarget)
                                void run('delivered', {
                                  ...trip,
                                  pickup: Number(v.get('pickup')),
                                  cash: cashValue(String(v.get('cash') ?? 0)),
                                })
                              }}
                            >
                              <input required name="pickup" placeholder={translate('再输入取餐号')} />
                              {!route.receipt && (
                                <input required name="cash" placeholder={translate('实收配送费 $')} />
                              )}
                              <button className="primary" disabled={!paid || !c.ready}>
                                {translate('确认已送达')}{' '}
                              </button>
                            </form>
                          </>
                        )}
                      </>
                    )}
                  </>
                )}
              </article>
            )
          })}
          {!web && (
            <details>
              <summary>{translate('接单与交付轨迹')}</summary>
              {board.history.map((r, i) => (
                <p key={i}>
                  {r.at} · {r.action} · {r.target} · {r.actor} · {r.detail}
                </p>
              ))}
            </details>
          )}
        </fieldset>
      )}
    </div>
  )
}
