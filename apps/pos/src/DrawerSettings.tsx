import { t as translate } from './translate.ts'
import { useState } from 'react'
import { M8Money } from './M8Money.tsx'
import { parseUSD } from './m8-money.ts'
import { money } from './ui.tsx'
type Drawer = {
  id: string
  account: string
  terminal: string
  enabled: boolean
  blind: boolean
  threshold: number
  amount: number
}
export type DrawerPolicy = {
  revision: number
  devices: { terminal: string; name: string }[]
  allowServer: boolean
  drawers: Drawer[]
}
export function DrawerSettings({
  policy,
  current,
  locked,
  save,
}: {
  policy: DrawerPolicy
  current: string
  locked: string
  save: (rows: Drawer[], allow: boolean) => void
}) {
  const draft = (r: Drawer) => ({
    ...r,
    amount: String(r.amount / 100),
    threshold: String(r.threshold / 100),
  })
  const [rows, set] = useState(() => policy.drawers.map(draft))
  const [allow, toggle] = useState(policy.allowServer)
  const [index, pick] = useState(0)
  const row = rows[index]!
  const update = (patch: Partial<typeof row>) =>
    set(rows.map((r, i) => (i === index ? { ...r, ...patch } : r)))
  const active = rows.filter((r) => r.enabled)
  const names = rows.map((r) => r.account.trim().toLowerCase())
  const problem =
    names.includes('') || new Set(names).size !== rows.length
      ? translate('请为每个钱箱填写不同的名称')
      : active.length > 1 && active.some((r) => !r.terminal)
        ? translate('共享钱箱只能启用一个。使用多个钱箱时，请分别绑定不同工位。')
        : new Set(active.map((r) => r.terminal)).size !== active.length
          ? translate('同一工位只能启用一个钱箱')
          : active.some((r) => r.terminal && !policy.devices.some((d) => d.terminal === r.terminal))
            ? translate('原工位已解绑，请重新选择工位或停用钱箱')
            : rows.some((r) => parseUSD(r.amount) === undefined || parseUSD(r.threshold) === undefined)
              ? translate('请核对备用金和复点阈值')
              : ''
  return (
    <div
      className="drawer-settings"
      data-unsaved={
        allow !== policy.allowServer ||
        JSON.stringify(rows) !== JSON.stringify(policy.drawers.map(draft))
      }
    >
      <aside>
        {rows.map((r, i) => (
          <button key={r.id} aria-pressed={i === index} onClick={() => pick(i)}>
            <b>{r.account || translate('未命名')}</b>
            <small>
              {!r.enabled
                ? translate('停用')
                : r.terminal
                  ? (policy.devices.find((d) => d.terminal === r.terminal)?.name ??
                    translate('工位已解绑'))
                  : translate('全店共享')}{' '}
              · {money(parseUSD(r.amount) ?? 0)}
            </small>
          </button>
        ))}
        <button
          disabled={!!locked || rows.length >= 100}
          onClick={() => {
            set([
              ...rows,
              draft({
                id: crypto.randomUUID(),
                account: '',
                terminal: current,
                enabled: true,
                blind: true,
                threshold: 0,
                amount: 0,
              }),
            ])
            pick(rows.length)
          }}
        >
          {translate('＋ 新增钱箱')}{' '}
        </button>
      </aside>
      <section className="m8-panel">
        {locked && <p className="m8-error">{locked}</p>}
        <fieldset disabled={!!locked} key={row.id}>
          <label>
            {translate('钱箱名称')}{' '}
            <input
              maxLength={100}
              value={row.account}
              onChange={(e) => update({ account: e.target.value })}
            />
          </label>
          <label>
            {translate('绑定工位')}{' '}
            <select value={row.terminal} onChange={(e) => update({ terminal: e.target.value })}>
              <option value="">{translate('共享钱箱 · 全店通用')}</option>
              {policy.devices.map((d) => (
                <option key={d.terminal} value={d.terminal}>
                  {d.name}
                  {d.terminal === current ? translate(' · 本工位') : ''}
                </option>
              ))}
              {row.terminal && !policy.devices.some((d) => d.terminal === row.terminal) && (
                <option value={row.terminal}>{translate('工位已解绑')}</option>
              )}
            </select>
          </label>
          <M8Money label="默认备用金" value={row.amount} onChange={(amount) => update({ amount })} />
          <label>
            {translate('清点方式')}{' '}
            <select
              value={row.blind ? 'yes' : 'no'}
              onChange={(e) => update({ blind: e.target.value === 'yes' })}
            >
              <option value="no">{translate('明点')}</option>
              <option value="yes">{translate('盲点')}</option>
            </select>
          </label>
          <M8Money
            label="复点阈值"
            value={row.threshold}
            onChange={(threshold) => update({ threshold })}
          />
          <label>
            {translate('钱箱状态')}{' '}
            <select
              value={row.enabled ? 'on' : 'off'}
              onChange={(e) => update({ enabled: e.target.value === 'on' })}
            >
              <option value="on">{translate('启用')}</option>
              <option value="off">{translate('停用')}</option>
            </select>
          </label>
          <label>
            {translate('全店服务员代收')}{' '}
            <select value={allow ? 'yes' : 'no'} onChange={(e) => toggle(e.target.value === 'yes')}>
              <option value="no">{translate('关闭')}</option>
              <option value="yes">{translate('允许')}</option>
            </select>
          </label>
        </fieldset>
        {problem && (
          <p role="alert" className="m8-error">
            {problem}
          </p>
        )}
        <footer>
          <button
            onClick={() => {
              set(policy.drawers.map(draft))
              pick(0)
              toggle(policy.allowServer)
            }}
          >
            {translate('撤销修改')}{' '}
          </button>
          <button
            className="solid"
            data-save
            disabled={!!locked || !!problem}
            onClick={() =>
              save(
                rows.map((r) => ({
                  ...r,
                  account: r.account.trim(),
                  amount: parseUSD(r.amount)!,
                  threshold: parseUSD(r.threshold)!,
                })),
                allow,
              )
            }
          >
            {translate('保存钱箱配置')}{' '}
          </button>
        </footer>
      </section>
    </div>
  )
}
