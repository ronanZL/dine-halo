import { useEffect, useRef, useState } from 'react'
import type { KitchenConfig, KitchenPreview, KitchenRequest } from '@dinehalo/contracts'
import type { Labels } from '../identity/AccountForm.tsx'
import { kitchenRequest } from './api.ts'
import './config.css'

type Published = { config: KitchenConfig; version: number }
type Rule = KitchenConfig['rules'][number]
type Printer = KitchenConfig['printers'][number]
type Station = KitchenConfig['stations'][number]
type Publish = Extract<KitchenRequest, { action: 'publish' }>
type Notice = 'loaded' | 'saved' | 'unknown' | 'conflict' | 'invalid' | 'offline'

function replace<T>(rows: T[], i: number, value: T) {
  return rows.map((row, index) => (index === i ? value : row))
}

export function KitchenConfigEditor({ token, t }: { token: string; t: Labels }) {
  const [original, setOriginal] = useState('')
  const [draft, setDraft] = useState<Published>()
  const [preview, show] = useState<KitchenPreview[]>()
  const [pending, remember] = useState<Publish>()
  const [products, setProducts] = useState<string[]>([])
  const [notice, report] = useState<Notice>('loaded')
  const [loading, busy] = useState(true)
  const [revision, refresh] = useState(0)
  const active = useRef(false)
  useEffect(() => {
    let current = true
    busy(true)
    kitchenRequest<Published>(token, { action: 'config' })
      .then((data) => {
        if (!current) return
        setOriginal(JSON.stringify(data.config))
        setDraft({ config: data.config, version: data.version })
        show(undefined)
        report('loaded')
      })
      .catch(() => {
        if (current) report('offline')
      })
      .finally(() => {
        if (current) busy(false)
      })
    return () => {
      current = false
    }
  }, [revision, token])
  const reload = (
    <button disabled={loading} className="secondary" onClick={() => refresh((n) => n + 1)}>
      {t('重新读取', 'Reload')}
    </button>
  )
  const messages = {
    saved: t('配置已发布', 'Configuration published'),
    conflict: t(
      '版本已更新，请重新读取并核对。未发布的修改将丢失。',
      'The version changed. Reload to check the latest settings. Local edits will be lost.',
    ),
    invalid: t(
      '请核对档口、打印机、路由和预警时间。',
      'Check stations, printers, routing and alert times.',
    ),
    offline: t('暂时无法读取，请检查门店连接。', 'Unable to load. Check the store connection.'),
    unknown: t('未收到发布回执，请核实原发布。', 'Publish result unknown. Verify the original request.'),
    loaded: '',
  }
  if (!draft)
    return (
      <div className="id-row">
        {loading ? t('读取配置…', 'Loading…') : messages.offline}
        {reload}
      </div>
    )
  const { config, version } = draft
  const edit = (changes: Partial<KitchenConfig>) => {
    setDraft({ version, config: { ...config, ...changes } })
    show(undefined)
    report('loaded')
  }
  const services: Record<string, string> = {
    table: t('堂食', 'Table'),
    eatIn: t('店内快餐', 'Eat in'),
    toGo: t('现场外带', 'To go'),
    pickup: t('预约自取', 'Pickup'),
  }
  const issues = preview?.filter((row) => row.issue) ?? []
  const ready = !!preview?.length && !issues.length
  const run = async (publish: boolean) => {
    if (active.current || loading) return
    active.current = true
    busy(true)
    const request: Publish | undefined = publish
      ? (pending ?? { action: 'publish', config, version, commandId: crypto.randomUUID() })
      : undefined
    try {
      if (request) {
        const result = await kitchenRequest<{ version: number }>(token, request)
        setOriginal(JSON.stringify(config))
        setDraft({ config, version: result.version })
        remember(undefined)
        show(undefined)
        report('saved')
      } else {
        const result = await kitchenRequest<{ rows: KitchenPreview[] }>(token, {
          action: 'preview',
          config,
        })
        show(result.rows)
        setProducts([...new Set(result.rows.map((row) => row.productId))])
        report('loaded')
      }
    } catch (error) {
      const code = error instanceof Error ? error.message : 'UNKNOWN'
      if (request && ['UNKNOWN', 'INTERNAL', 'UNAVAILABLE'].includes(code)) {
        remember(request)
        report('unknown')
      } else {
        show(undefined)
        remember(undefined)
        report(
          code === 'UNKNOWN'
            ? 'offline'
            : code.includes('CONFLICT') || code.includes('VERSION')
              ? 'conflict'
              : 'invalid',
        )
      }
    } finally {
      active.current = false
      busy(false)
    }
  }
  const patchStation = (i: number, value: Station) =>
    edit({ stations: replace(config.stations, i, value) })
  const patchPrinter = (i: number, value: Printer) =>
    edit({ printers: replace(config.printers, i, value) })
  const patchRule = (i: number, value: Rule) => edit({ rules: replace(config.rules, i, value) })
  return (
    <div className="kc-editor" data-unsaved={JSON.stringify(config) !== original}>
      <div className="id-row kc-toolbar">
        <h2>{t('厨房配置', 'Kitchen setup')}</h2>
        <span className="badge">v{version}</span>
        {!pending && reload}
        <button
          className="secondary id-end"
          disabled={loading || !!pending}
          onClick={() => void run(false)}
        >
          {t('预演分单', 'Preview routing')}
        </button>
        <button
          className="primary"
          disabled={loading || (!pending && !ready)}
          data-save
          onClick={() => void run(true)}
        >
          {pending ? t('核实原发布', 'Verify publication') : t('发布配置', 'Publish configuration')}
        </button>
      </div>
      {notice !== 'loaded' && <p role={notice === 'saved' ? 'status' : 'alert'}>{messages[notice]}</p>}
      {preview && (
        <section className="kc-results">
          <strong>
            {issues.length
              ? t('请修正后重新预演', 'Correct these issues and preview again')
              : t('分单预演', 'Routing preview')}{' '}
            · {issues.length || preview.length}
          </strong>
          <div className="kc-scroll">
            {(issues.length ? issues : preview).map((row, i) => (
              <div className="kc-result" key={i}>
                <span>
                  <b>{row.code || row.productId}</b> · {row.componentId}
                  {row.productId !== row.code && <small> · {row.productId}</small>}
                </span>
                <span>{services[row.service] ?? row.service}</span>
                {row.issue ? (
                  <strong>
                    {row.issue === 'missing'
                      ? t('缺少路由', 'Missing route')
                      : row.issue === 'conflict'
                        ? t('规则冲突', 'Rule conflict')
                        : t('配置无效', 'Invalid configuration')}
                  </strong>
                ) : (
                  <span>
                    {row.station} · {row.printers.join(' / ') || t('厨显', 'Display')}
                  </span>
                )}
                <small>{row.ruleIds.join(' / ') || row.station}</small>
              </div>
            ))}
          </div>
        </section>
      )}
      <fieldset disabled={loading || !!pending}>
        <section>
          <div className="id-row">
            <h3>{t('档口与计时', 'Stations & timers')}</h3>
            <button
              className="secondary id-end"
              onClick={() =>
                edit({
                  stations: [
                    ...config.stations,
                    { id: '', mode: 'display', printers: [], warningMinutes: 10, overdueMinutes: 15 },
                  ],
                })
              }
            >
              {t('新增档口', 'Add station')}
            </button>
          </div>
          {config.stations.map((row, i) => {
            const patch = (partial: Partial<Station>) => patchStation(i, { ...row, ...partial })
            return (
              <div className="kc-row" key={i}>
                <label>
                  {t('档口代码', 'Station ID')}
                  <input
                    value={row.id}
                    maxLength={48}
                    onChange={(e) => {
                      const id = e.target.value
                      edit({
                        stations: replace(config.stations, i, { ...row, id }),
                        rules: config.rules.map((rule) =>
                          rule.station === row.id ? { ...rule, station: id } : rule,
                        ),
                      })
                    }}
                  />
                </label>
                <label>
                  {t('出单方式', 'Channel')}
                  <select
                    value={row.mode}
                    onChange={(e) =>
                      patch({
                        mode: e.target.value as Station['mode'],
                        ...(e.target.value === 'display' ? { printers: [] } : {}),
                      })
                    }
                  >
                    <option value="display">{t('纯厨显', 'Display')}</option>
                    <option value="paper">{t('纯纸', 'Paper')}</option>
                    <option value="both">{t('双通道', 'Both')}</option>
                  </select>
                </label>
                <label>
                  {t('预警（分钟）', 'Warning (min)')}
                  <input
                    type="number"
                    min={1}
                    value={row.warningMinutes || ''}
                    onChange={(e) => patch({ warningMinutes: Number(e.target.value) })}
                  />
                </label>
                <label>
                  {t('超时（分钟）', 'Overdue (min)')}
                  <input
                    type="number"
                    min={1}
                    value={row.overdueMinutes || ''}
                    onChange={(e) => patch({ overdueMinutes: Number(e.target.value) })}
                  />
                </label>
                <button onClick={() => edit({ stations: config.stations.filter((_, j) => j !== i) })}>
                  {t('删除档口', 'Remove station')}
                </button>
                {row.mode !== 'display' && (
                  <div className="id-row kc-wide">
                    <span>{t('厨票打印机', 'Kitchen printers')}</span>
                    {!config.printers.length && t('请先新增打印机', 'Add a printer below')}
                    {config.printers.map(({ id }, j) => (
                      <label className="id-row" key={j}>
                        <input
                          type="checkbox"
                          checked={row.printers.includes(id)}
                          onChange={(e) =>
                            patch({
                              printers: e.target.checked
                                ? [...row.printers, id]
                                : row.printers.filter((p) => p !== id),
                            })
                          }
                        />
                        {id}
                      </label>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </section>
        <section>
          <div className="id-row">
            <h3>{t('设备与票面', 'Printers & templates')}</h3>
            <button
              className="secondary id-end"
              onClick={() =>
                edit({
                  printers: [
                    ...config.printers,
                    { id: '', address: '', kind: 'tcp', width: 80, language: 'both', large: false },
                  ],
                })
              }
            >
              {t('新增打印机', 'Add printer')}
            </button>
          </div>
          {config.printers.length > 0 && (
            <p>
              {t(
                '局域网使用私有 IPv4 地址和端口 9100。USB 设备请填写门店主机上的 Windows 队列名称。',
                'Use a private LAN IPv4 address on port 9100. For USB, enter the Windows queue name on the Store Host.',
              )}
            </p>
          )}
          {config.printers.map((row, i) => {
            const patch = (partial: Partial<Printer>) => patchPrinter(i, { ...row, ...partial })
            return (
              <div className="kc-row kc-printer" key={i}>
                <label>
                  {t('设备代码', 'Printer ID')}
                  <input
                    maxLength={48}
                    value={row.id}
                    onChange={(e) => {
                      const id = e.target.value
                      edit({
                        printers: replace(config.printers, i, { ...row, id }),
                        stations: config.stations.map((s) => ({
                          ...s,
                          printers: s.printers.map((p) => (p === row.id ? id : p)),
                        })),
                        ...(config.receiptPrinter === row.id ? { receiptPrinter: id } : {}),
                      })
                    }}
                  />
                </label>
                <label>
                  {t('连接', 'Connection')}
                  <select
                    value={row.kind}
                    onChange={(e) => patch({ kind: e.target.value as Printer['kind'], address: '' })}
                  >
                    <option value="tcp">{t('局域网', 'LAN')}</option>
                    <option value="windows">Windows / USB</option>
                  </select>
                </label>
                <label>
                  {row.kind === 'tcp' ? t('局域网地址', 'LAN address') : t('打印队列名称', 'Queue name')}
                  <input value={row.address} onChange={(e) => patch({ address: e.target.value })} />
                </label>
                <label>
                  {t('纸宽', 'Width')}
                  <select
                    value={row.width}
                    onChange={(e) => patch({ width: Number(e.target.value) as 58 | 80 })}
                  >
                    <option value={80}>80 mm</option>
                    <option value={58}>58 mm</option>
                  </select>
                </label>
                <label>
                  {t('语言', 'Language')}
                  <select
                    value={row.language}
                    onChange={(e) => patch({ language: e.target.value as Printer['language'] })}
                  >
                    <option value="both">{t('双语', 'Bilingual')}</option>
                    <option value="zh">中文</option>
                    <option value="en">English</option>
                  </select>
                </label>
                <label className="id-row">
                  <input
                    type="checkbox"
                    checked={row.large}
                    onChange={(e) => patch({ large: e.target.checked })}
                  />
                  {t('大字', 'Large')}
                </label>
                <button
                  onClick={() => {
                    const next = {
                      ...config,
                      printers: config.printers.filter((_, j) => j !== i),
                      stations: config.stations.map((s) => ({
                        ...s,
                        printers: s.printers.filter((p) => p !== row.id),
                      })),
                    }
                    if (row.id === next.receiptPrinter) delete next.receiptPrinter
                    setDraft({ version, config: next })
                    show(undefined)
                    report('loaded')
                  }}
                >
                  {t('删除打印机', 'Remove printer')}
                </button>
              </div>
            )
          })}
          <div className="id-row kc-receipt">
            <label>
              {t('收据打印机', 'Receipt printer')}
              <select
                value={config.receiptPrinter ?? ''}
                onChange={(e) => {
                  const next = { ...config }
                  if (e.target.value) next.receiptPrinter = e.target.value
                  else delete next.receiptPrinter
                  setDraft({ version, config: next })
                  show(undefined)
                  report('loaded')
                }}
              >
                <option value="">{t('未配置', 'Unassigned')}</option>
                {config.printers.map((p, i) => (
                  <option key={i} value={p.id}>
                    {p.id}
                  </option>
                ))}
              </select>
            </label>
            <label className="id-row">
              <input
                type="checkbox"
                checked={config.autoReceipt}
                onChange={(e) => edit({ autoReceipt: e.target.checked })}
              />
              {t('收款后自动打印', 'Auto-print after payment')}
            </label>
            <label className="id-row">
              <input
                type="checkbox"
                checked={config.requirePackCheck !== false}
                onChange={(e) => edit({ requirePackCheck: e.target.checked })}
              />
              {t('外带单必须出餐核对', 'Require packing checks for takeout')}
            </label>
          </div>
        </section>
        <section>
          <div className="id-row">
            <h3>{t('分单规则', 'Routing rules')}</h3>
            <button
              className="secondary id-end"
              onClick={() =>
                edit({
                  rules: [
                    { id: crypto.randomUUID(), station: config.stations[0]?.id ?? '', productId: '' },
                    ...config.rules,
                  ],
                })
              }
            >
              {t('新增规则', 'Add rule')}
            </button>
          </div>
          <p>
            {t(
              '组件优先于商品，商品优先于分类。同一层级优先使用订单类型专用规则。',
              'Component overrides product, then category. Service-specific rules win at each level.',
            )}
          </p>
          <datalist id="kc-products">
            {[
              ...new Set([
                ...products,
                ...config.rules.flatMap((r) => ('productId' in r ? [r.productId] : [])),
              ]),
            ].map((id) => (
              <option key={id} value={id} />
            ))}
          </datalist>
          <datalist id="kc-parts">
            {['main', 'soup', 'rice', 'main1', 'main2'].map((id) => (
              <option key={id} value={id} />
            ))}
          </datalist>
          {config.rules.map((rule, i) => {
            const level =
              'category' in rule ? 'category' : rule.componentId !== undefined ? 'component' : 'product'
            const patch = (value: Rule) => patchRule(i, value)
            const common = {
              id: rule.id,
              station: rule.station,
              ...(rule.service ? { service: rule.service } : {}),
            }
            return (
              <div className="kc-row kc-rule" key={rule.id}>
                <small className="kc-wide">{rule.id}</small>
                <label>
                  {t('层级', 'Level')}
                  <select
                    value={level}
                    onChange={(e) => {
                      const productId = 'productId' in rule ? rule.productId : ''
                      patch(
                        e.target.value === 'category'
                          ? { ...common, category: '' }
                          : {
                              ...common,
                              productId,
                              ...(e.target.value === 'component' ? { componentId: 'main' } : {}),
                            },
                      )
                    }}
                  >
                    <option value="category">{t('分类', 'Category')}</option>
                    <option value="product">{t('商品', 'Product')}</option>
                    <option value="component">{t('组件', 'Component')}</option>
                  </select>
                </label>
                {'category' in rule ? (
                  <label>
                    {t('分类名', 'Category name')}
                    <input
                      value={rule.category}
                      onChange={(e) => patch({ ...rule, category: e.target.value })}
                    />
                  </label>
                ) : (
                  <label>
                    {t('商品 ID', 'Product ID')}
                    <input
                      list="kc-products"
                      value={rule.productId}
                      onChange={(e) => patch({ ...rule, productId: e.target.value })}
                    />
                  </label>
                )}
                {'productId' in rule && level === 'component' ? (
                  <label>
                    {t('组件 ID', 'Component ID')}
                    <input
                      list="kc-parts"
                      value={rule.componentId}
                      onChange={(e) => patch({ ...rule, componentId: e.target.value })}
                    />
                  </label>
                ) : (
                  <span />
                )}
                <label>
                  {t('订单类型', 'Service')}
                  <select
                    value={rule.service ?? ''}
                    onChange={(e) => {
                      const next = { ...rule }
                      if (!e.target.value) delete next.service
                      else next.service = e.target.value as NonNullable<Rule['service']>
                      patch(next)
                    }}
                  >
                    <option value="">{t('全部类型', 'All')}</option>
                    {Object.entries(services).map(([id, name]) => (
                      <option key={id} value={id}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {t('目标档口', 'Station')}
                  <select
                    value={rule.station}
                    onChange={(e) => patch({ ...rule, station: e.target.value })}
                  >
                    {!config.stations.some((s) => s.id === rule.station) && (
                      <option value={rule.station}>
                        {t('缺失', 'Missing')} · {rule.station}
                      </option>
                    )}
                    {config.stations.map((s, index) => (
                      <option key={index} value={s.id}>
                        {s.id}
                      </option>
                    ))}
                  </select>
                </label>
                <button onClick={() => edit({ rules: config.rules.filter((_, j) => j !== i) })}>
                  {t('删除规则', 'Remove rule')}
                </button>
              </div>
            )
          })}
        </section>
      </fieldset>
    </div>
  )
}
