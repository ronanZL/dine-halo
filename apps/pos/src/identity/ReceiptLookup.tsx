import { Operation } from '../Payments.tsx'
import { unresolved } from '../payments.ts'
import { useState } from 'react'
import type { Receipt } from '@dinehalo/contracts'
import type { Store } from '../api.ts'
import type { ReactNode } from 'react'
import { ChevronDown, CircleCheck } from 'lucide-react'
import { stamp } from '../preferences.ts'
import { Modal, money, orderLabel } from '../ui.tsx'
import { t } from '../translate.ts'
import { staffLabel } from './staff.ts'

type Lookup =
  | { status: 'unknown' | 'absent' | 'denied' | 'conflict' }
  | { status: 'committed'; result: Receipt; actor: string; terminal: string }

export async function lookup(
  access: Store['access'],
  commandId: string,
  body?: string,
): Promise<Lookup> {
  try {
    const response = await access('/api/receipt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ commandId, ...(body ? { input: JSON.parse(body) } : {}) }),
      signal: AbortSignal.timeout(6000),
    })
    if (response.status === 403) return { status: 'denied' }
    if (response.status === 409) return { status: 'conflict' }
    const value = await response.json()
    if (
      response.ok &&
      value.ok === true &&
      (value.status === 'absent' ||
        (value.status === 'committed' && value.result?.entityId && value.actor && value.terminal))
    )
      return value
  } catch {
    /* Transport errors do not establish that a command was absent. */
  }
  return { status: 'unknown' }
}
type Result = { id: string; value: Lookup; advanced: boolean }
function ReceiptResult({ result, api }: { result: Result; api: Store }) {
  const { value } = result
  return (
    <div
      role="status"
      className="mt-3 grid gap-1 break-words [overflow-wrap:anywhere] rounded-xl bg-slate-50 p-3"
    >
      {value.status === 'committed' ? (
        <>
          <div>
            <strong className="text-emerald-800">{t('已提交')}</strong> ·{' '}
            {staffLabel(api.state, value.actor)}
          </div>
          {value.result.paymentId && (
            <p>
              {t('收款流水')} · {value.result.paymentId}
            </p>
          )}
          <p>
            {t('原终端')} · {value.terminal}
          </p>
          {result.advanced && (
            <p>
              {t('对象')} · {value.result.entityId}
            </p>
          )}
          {api.state?.m7?.ops.some((o) => o.id === value.result.entityId && o.method === 'card') ? (
            <Operation
              op={api.state.m7.ops.find((o) => o.id === value.result.entityId)!}
              state={api.state}
            />
          ) : (
            value.result.paymentId && <p>{t('请先核对实收现金，请勿重复收款')}</p>
          )}
        </>
      ) : (
        <strong>
          {t(
            value.status === 'absent'
              ? '未提交'
              : value.status === 'denied'
                ? '没有操作权限'
                : '仍未核实，请稍后重查',
          )}
        </strong>
      )}
    </div>
  )
}

export function ReceiptLookup({ api, close }: { api: Store; close: () => void }) {
  const [busy, wait] = useState(false)
  const [advanced, toggle] = useState(false)
  const [command, set] = useState('')
  const [receipt, show] = useState<Result>()
  const state = api.state
  if (!state) return null
  const pending = state.closing?.pending ?? []
  const local = [...new Set([...api.handoffIds, ...api.pendingCashCommands])].filter(
    (id) => !pending.some((p) => p.commandId === id),
  )
  const count = pending.length + local.length + (api.state?.m7?.ops.filter(unresolved).length ?? 0)
  const blocked = busy || api.offline
  const valid = /^[a-zA-Z0-9_-]{1,64}$/.test(command.trim())
  async function verify(id: string, advanced = false) {
    if (blocked || !id) return
    wait(true)
    show(undefined)
    const value = await lookup(api.access, id)
    show({ id, value, advanced })
    wait(false)
  }
  function row(id: string, title: string, meta: ReactNode, amount?: number) {
    return (
      <li key={id} className="rounded-xl border border-slate-200 p-4">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-lg font-bold">
              <span>{title}</span>
              {amount !== undefined && <span>{money(amount)}</span>}
            </div>
            <div className="mt-1 text-sm text-slate-600">{meta}</div>
          </div>
          <button className="primary" disabled={blocked} onClick={() => void verify(id)}>
            {t('核实回执')}
          </button>
        </div>
        {receipt?.id === id && !receipt.advanced && <ReceiptResult result={receipt} api={api} />}
      </li>
    )
  }
  return (
    <Modal title={t('异常交易核对')} api={api} close={close}>
      <section className="grid gap-4 pt-4">
        {api.state?.m7?.ops.filter(unresolved).map((op) => (
          <Operation key={op.id} state={api.state!} op={op} api={api} />
        ))}
        {api.offline ? (
          <p role="alert">{t('连接中断后请重新查询')}</p>
        ) : count === 0 ? (
          <div
            className="grid justify-items-center gap-3 rounded-xl bg-emerald-50 py-7 text-emerald-900"
            role="status"
          >
            <CircleCheck size={32} aria-hidden="true" />
            <strong className="text-lg">{t('当前没有待核实交易')}</strong>
          </div>
        ) : (
          <div className="grid gap-3">
            <h3>
              {t('待核实交易')} · {count}
            </h3>
            <ul className="grid gap-3">
              {pending.map((item) => {
                const order = state.orders.find((o) => o.payment?.id === item.paymentId)
                const payment = order?.payment
                const split = state.settlements?.find((s) => s.id === item.paymentId)
                const tables = [
                  ...new Set(split?.bills.flatMap((b) => b.lines.map((l) => l.tableId)).filter(Boolean)),
                ]
                const label =
                  tables.join(' / ') ||
                  payment?.tableId ||
                  (order ? t(orderLabel(order)) : t('收款待核实'))
                const at = payment?.at ?? split?.at
                return row(
                  item.commandId,
                  label,
                  <>
                    <p>
                      {t('收款人')} · {staffLabel(state, payment?.collectedBy ?? split?.actor)}
                    </p>
                    {at && <time dateTime={at}>{stamp(at, state.store.zone)}</time>}
                  </>,
                  item.paid,
                )
              })}
              {local.map((id) => row(id, t('等待核实原操作'), '…' + id.slice(-8)))}
            </ul>
          </div>
        )}
        <p className="text-sm text-slate-600">{t('查询只读，不会重复收款或确认现金')}</p>
        <div className="border-t border-slate-200 pt-1">
          <button
            type="button"
            aria-expanded={advanced}
            disabled={busy}
            className="w-full justify-between text-emerald-800"
            onClick={() => {
              toggle(!advanced)
              show(undefined)
            }}
          >
            {t('高级查询')}{' '}
            <ChevronDown aria-hidden="true" size={20} className={advanced ? 'rotate-180' : ''} />
          </button>
          {advanced && (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                if (valid) void verify(command.trim(), true)
              }}
            >
              <div className="flex items-end gap-3">
                <label className="min-w-0 flex-1">
                  {t('命令号')}
                  <input
                    className="mt-1 border rounded-lg p-3 w-full"
                    maxLength={64}
                    value={command}
                    placeholder={t('请输入原操作的命令号')}
                    onChange={(e) => {
                      set(e.target.value)
                      show(undefined)
                    }}
                    disabled={busy}
                  />
                </label>
                <button type="submit" className="primary" disabled={blocked || !valid}>
                  {t('查询回执')}
                </button>
              </div>
              {!!command.trim() && !valid && <p>{t('仅支持字母数字下划线和短横线')}</p>}
              {receipt?.advanced && <ReceiptResult result={receipt} api={api} />}
            </form>
          )}
        </div>
      </section>
    </Modal>
  )
}
