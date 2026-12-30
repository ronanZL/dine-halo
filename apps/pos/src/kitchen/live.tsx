import { useEffect, useRef, useState } from 'react'
import type { KitchenRequest } from '@dinehalo/contracts'
import type { Labels } from '../identity/AccountForm.tsx'
import { kitchenRequest } from './api.ts'

type Action = Extract<KitchenRequest, { commandId: string }>
export function useLiveBoard<T>(token: string, query: KitchenRequest, t: Labels) {
  const key = JSON.stringify(query)
  const [snapshot, setSnapshot] = useState<{ key: string; data: T }>()
  const [offline, pause] = useState(false)
  const [pending, remember] = useState<Action>()
  const [saving, busy] = useState(false)
  const [issue, report] = useState('')
  const [revision, refresh] = useState(0)
  const writing = useRef(false)
  const epoch = useRef(0)
  const data = snapshot?.key === key ? snapshot.data : undefined
  useEffect(() => {
    let closed = false
    let timer: number
    async function poll() {
      const current = epoch.current
      try {
        const next = await kitchenRequest<T>(token, JSON.parse(key))
        if (closed || epoch.current !== current) return
        setSnapshot({ key, data: next })
        pause(false)
        busy(false)
        writing.current = false
      } catch {
        if (!closed && epoch.current === current) pause(true)
      } finally {
        if (!closed) timer = window.setTimeout(poll, 2000)
      }
    }
    if (!saving || !writing.current) void poll()
    return () => {
      closed = true
      window.clearTimeout(timer)
    }
  }, [token, key, revision, saving])
  async function submit(input: Action) {
    if (writing.current || offline || !data || saving || (pending && pending !== input)) return
    writing.current = true
    epoch.current++
    busy(true)
    report('')
    try {
      await kitchenRequest(token, input)
      remember(undefined)
    } catch (error) {
      const code = error instanceof Error ? error.message : 'UNKNOWN'
      if (code === 'UNKNOWN' || code === 'UNAVAILABLE') remember(input)
      else {
        remember(undefined)
        report(
          code === 'APPROVAL_REQUIRED'
            ? t('请先核实经理批准和处置原因。', 'Check manager approval and the reason.')
            : code === 'FORBIDDEN'
              ? t('没有此操作权限。', 'Permission denied.')
              : t(
                  '操作未完成，请核对更新后的状态和输入。',
                  'Action not completed. Check the latest status and entries.',
                ),
        )
      }
    } finally {
      writing.current = false
      refresh((n) => n + 1)
    }
  }
  const banner = (
    <>
      {offline ? (
        <div className="kb-warning" role="alert">
          {t(
            '连接中断，已暂停操作。正在重新读取…',
            'Connection lost. Actions paused while reconnecting…',
          )}
        </div>
      ) : (
        !data && <p role="status">{t('正在读取…', 'Loading…')}</p>
      )}
      {pending && (
        <div className="id-row kb-warning" role="alert">
          {t('回执待查，请核实原操作。', 'Result unknown. Verify the original action.')}
          <button disabled={offline || saving || !data} onClick={() => void submit(pending)}>
            {t('核实原操作', 'Verify action')}
          </button>
        </div>
      )}
      {issue && (
        <div role="alert" className="kb-warning">
          {issue}
        </div>
      )}
    </>
  )
  return { data, submit, banner, disabled: saving || offline || !!pending || !data }
}
