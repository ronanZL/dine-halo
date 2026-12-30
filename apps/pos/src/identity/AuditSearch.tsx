import { useEffect, useState } from 'react'
import { Search } from 'lucide-react'
import { preferences } from '../preferences.ts'

type Row = {
  source: 'business' | 'identity'
  seq: number
  at: string
  day: string | null
  dayId: string | null
  commandId: string | null
  action: string
  outcome: 'success' | 'failure'
  actor: string
  approver: string
  terminal: string
  target: string
  reason: string
  changes: string
}
type Page = { rows: Row[]; more: boolean }
type Props = { access: (path: string, init?: RequestInit) => Promise<Response> }

const empty = { day: '', order: '', employee: '', terminal: '', outcome: '' }
export function AuditSearch({ access }: Props) {
  const english = preferences().language === 'en'
  const t = (zh: string, en: string) => (english ? en : zh)
  const [fields, setFields] = useState(empty)
  const [request, setRequest] = useState({ ...empty, offset: 0 })
  const [page, setPage] = useState<Page>()
  const [error, setError] = useState(false)
  useEffect(() => {
    const abort = new AbortController()
    setPage(undefined)
    setError(false)
    const { outcome, ...params } = request
    void access('/api/audit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(outcome ? request : params),
      signal: abort.signal,
      cache: 'no-store',
    })
      .then(async (response) => {
        if (!response.ok) throw Error()
        const data = await response.json()
        if (!data.ok || !Array.isArray(data.rows)) throw Error()
        if (!abort.signal.aborted) setPage(data)
      })
      .catch(() => {
        if (!abort.signal.aborted) setError(true)
      })
    return () => abort.abort()
  }, [request, access])
  const labels = [
    ['day', t('营业日或批次编号', 'Business date or batch ID')],
    ['order', t('订单编号', 'Order ID')],
    ['employee', t('员工或批准人', 'Employee or approver')],
    ['terminal', t('终端', 'Terminal')],
  ] as const
  return (
    <section
      className="workspace h-full"
      style={{
        display: 'grid',
        gridTemplateColumns: 'minmax(0,1fr)',
        alignContent: 'start',
        gap: 12,
        overflowWrap: 'anywhere',
      }}
    >
      <h2>{t('业务与身份审计', 'Transactions and account activity')}</h2>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          setRequest({ ...fields, offset: 0 })
        }}
        style={{
          display: 'grid',
          gap: 12,
          gridTemplateColumns: 'repeat(auto-fit,minmax(165px,1fr))',
          alignItems: 'end',
        }}
      >
        {labels.map(([key, label]) => (
          <label key={key}>
            {label}
            <input
              style={{
                width: '100%',
                padding: '8px',
                background: 'white',
                border: '1px solid var(--line)',
                borderRadius: 8,
                minHeight: 46,
              }}
              maxLength={128}
              autoComplete="off"
              placeholder={key === 'day' ? 'YYYY-MM-DD' : ''}
              value={fields[key]}
              onChange={(event) => setFields({ ...fields, [key]: event.target.value })}
            />
          </label>
        ))}
        <label>
          {t('结果', 'Outcome')}
          <select
            style={{
              width: '100%',
              padding: '8px',
              background: 'white',
              border: '1px solid var(--line)',
              borderRadius: 8,
              minHeight: 46,
            }}
            value={fields.outcome}
            onChange={(event) => setFields({ ...fields, outcome: event.target.value })}
          >
            <option value="">{t('全部', 'All')}</option>
            <option value="success">{t('成功', 'Success')}</option>
            <option value="failure">{t('失败', 'Failure')}</option>
          </select>
        </label>
        <div className="id-row">
          <button type="submit" className="primary">
            <Search size={18} />
            {t('查询', 'Search')}
          </button>
          <button
            type="button"
            onClick={() => {
              setFields(empty)
              setRequest({ ...empty, offset: 0 })
            }}
          >
            {t('重置', 'Reset')}
          </button>
        </div>
      </form>
      <div role="status">
        {error
          ? t('无法查询，请检查连接与权限后重试', 'Check access and connection, then try again.')
          : !page
            ? t('查询中…', 'Searching…')
            : !page.rows.length
              ? t('没有匹配的记录', 'No matching records')
              : t('当前显示', 'Showing') +
                ' ' +
                (request.offset + 1) +
                '–' +
                (request.offset + page.rows.length)}
      </div>
      {page?.rows.map((row) => (
        <article
          key={row.source + row.seq}
          style={{
            display: 'grid',
            gap: 8,
            minWidth: 0,
            padding: 16,
            background: 'white',
            border: '1px solid var(--line)',
            borderRadius: 12,
          }}
        >
          <div className="id-row">
            <strong>{row.action}</strong>
            <span style={{ color: row.outcome === 'success' ? 'var(--green)' : '#9b310c' }}>
              {row.outcome === 'success' ? t('成功', 'Success') : t('失败', 'Failure')}
            </span>
            <span>
              {row.source === 'identity' ? t('身份', 'Account') : t('业务', 'Business')} #{row.seq}
            </span>
            <time className="id-end" dateTime={row.at}>
              {new Date(row.at).toLocaleString(english ? 'en-US' : 'zh-CN')}
            </time>
          </div>
          <div
            style={{
              display: 'grid',
              gap: 10,
              gridTemplateColumns: 'repeat(auto-fit,minmax(235px,1fr))',
            }}
          >
            {[
              [t('发起人', 'Operator'), row.actor],
              [t('批准人', 'Approver'), row.approver],
              [t('终端', 'Terminal'), row.terminal],
              [t('对象', 'Target'), row.target],
              [t('命令号', 'Command ID'), row.commandId],
              [t('营业日', 'Business day'), [row.day, row.dayId].filter(Boolean).join(' · ')],
            ].map(([label, value]) =>
              value ? (
                <div key={label}>
                  <small>{label}</small>
                  <div>{value}</div>
                </div>
              ) : null,
            )}
          </div>
          {row.changes && <div>{row.changes}</div>}
          {row.reason && (
            <div>
              {t('原因', 'Reason')} · {row.reason}
            </div>
          )}
        </article>
      ))}
      {page && (page.more || request.offset > 0) && (
        <div className="id-row">
          <button
            type="button"
            disabled={!request.offset}
            onClick={() => setRequest({ ...request, offset: request.offset - 50 })}
          >
            {t('上一页', 'Previous')}
          </button>
          <button
            type="button"
            disabled={!page.more}
            onClick={() => setRequest({ ...request, offset: request.offset + 50 })}
          >
            {t('下一页', 'Next')}
          </button>
        </div>
      )}
    </section>
  )
}
