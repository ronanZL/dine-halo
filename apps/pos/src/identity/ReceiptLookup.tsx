import { useState } from 'react'
import type { Receipt } from '@dinehalo/contracts'
import type { Store } from '../api.ts'
import { Modal, money } from '../ui.tsx'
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
export function ReceiptLookup({ api, close }: { api: Store; close: () => void }) {
  const [busy, wait] = useState(false)
  const [command, set] = useState('')
  const [receipt, show] = useState<{ id: string; value: Lookup }>()
  const items = api.state?.closing?.pending ?? []
  async function verify(id: string) {
    if (busy || api.offline || !id) return
    wait(true)
    show(undefined)
    const value = await lookup(api.access, id)
    show({ id, value })
    wait(false)
  }
  return (
    <Modal title={t('核实交易')} api={api} close={close}>
      <section className="grid gap-4 py-4">
        <p>{t('只读查询，不会重发原命令')}</p>
        <div className="row">
          <label className="flex-1">
            {t('命令号')}{' '}
            <input
              className="border rounded p-3 w-full"
              maxLength={64}
              value={command}
              onChange={(e) => {
                set(e.target.value)
                show(undefined)
              }}
              disabled={busy}
              autoComplete="off"
            />
          </label>
          <button
            disabled={busy || api.offline || !command.trim()}
            className="primary"
            onClick={() => void verify(command.trim())}
          >
            {t('查询回执')}
          </button>
        </div>
        {receipt && (
          <div className="review break-all" role="status">
            {receipt.id}
            <br />
            {receipt.value.status === 'committed' ? (
              <>
                <strong>{t('已提交')}</strong> · {staffLabel(api.state, receipt.value.actor)} ·{' '}
                {receipt.value.terminal}
                <p>
                  {t('对象')} · {receipt.value.result.entityId}
                </p>
                {receipt.value.result.paymentId && (
                  <p>
                    {t('收款流水')} · {receipt.value.result.paymentId}
                  </p>
                )}
              </>
            ) : (
              t(
                receipt.value.status === 'absent'
                  ? '未提交'
                  : receipt.value.status === 'denied'
                    ? '没有操作权限'
                    : '仍未核实，请稍后重查',
              )
            )}
          </div>
        )}
        {items.map((item) => (
          <div key={item.commandId} className="review row">
            <div className="break-all">
              <strong>
                {t('收款待核实')} · {money(item.paid)}
              </strong>
              <br />
              {item.terminal}
              <br />
              {item.commandId}
            </div>
            <button
              className="secondary"
              disabled={busy || api.offline}
              onClick={() => void verify(item.commandId)}
            >
              {t('查看回执')}
            </button>
          </div>
        ))}
      </section>
    </Modal>
  )
}
