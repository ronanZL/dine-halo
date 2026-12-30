import { useEffect, useState } from 'react'
import type { KitchenRequest, LegacyTask } from '@dinehalo/contracts'
import { t } from '../translate.ts'

async function kitchen(token: string, request: KitchenRequest) {
  const response = await fetch('/api/kitchen', {
    method: 'POST',
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/json',
      'X-Store-Version': '1',
      Authorization: 'Bearer ' + token,
    },
    body: JSON.stringify(request),
    signal: AbortSignal.timeout(10000),
  })
  if (!response.ok) throw Error('Kitchen unavailable')
  return response.json() as Promise<{ tasks: LegacyTask[] } | { reviewedAt: number }>
}

export function LegacyKitchen({ token, english }: { token: string; english: boolean }) {
  const label = (zh: string, en: string) => (english ? en : t(zh))
  const [tasks, setTasks] = useState<LegacyTask[]>([])
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [revision, reload] = useState(0)
  const [pending, remember] = useState<Extract<KitchenRequest, { action: 'review' }>>()
  useEffect(() => {
    let active = true
    kitchen(token, { action: 'legacy' })
      .then((data) => {
        if (!active || !('tasks' in data)) return
        setTasks(data.tasks)
        setFailed(false)
        remember((old) =>
          data.tasks.some((task) => task.taskId === old?.taskId && task.reviewedAt === null)
            ? old
            : undefined,
        )
      })
      .catch(() => {
        if (active) setFailed(true)
      })
    return () => {
      active = false
    }
  }, [token, revision])
  const waiting = tasks.filter((task) => task.reviewedAt === null)
  if (failed)
    return (
      <div role="alert" className="id-row">
        {label(
          '请重新读取旧任务，核实上次操作结果。',
          'Reload previous tasks to verify the last action.',
        )}
        <button onClick={() => reload((n) => n + 1)}>{label('重新核实', 'Verify again')}</button>
      </div>
    )
  if (!tasks.length) return null
  return (
    <details className="id-card">
      <summary style={{ cursor: 'pointer', minHeight: 44 }}>
        <strong>
          {label('升级前厨房任务', 'Pre-upgrade kitchen tasks')} · {waiting.length}{' '}
          {label('待核实', 'pending')}
        </strong>
      </summary>
      <p>
        {label(
          '请向档口逐份核实。登记不会打印、重做或变更订单。',
          'Check each portion with the station. Recording a review does not print, remake or change the order.',
        )}
      </p>
      {tasks.map((task) => (
        <section key={task.taskId} style={{ overflowWrap: 'anywhere' }}>
          <strong>
            {task.tableId ?? '#' + task.pickup} · {task.code} · {new Date(task.created).toLocaleString()}
          </strong>
          <p>
            {label('订单', 'Order')} {task.orderId} · {label('份号', 'Portion')} {task.portionId}{' '}
            {task.status === 'cancelled' && label('已撤销', 'Cancelled')}
          </p>
          {task.reviewedAt !== null ? (
            <p>
              {label('已核实', 'Reviewed')} · {task.reviewer} ·{' '}
              {new Date(task.reviewedAt).toLocaleString()} · {task.reason}
            </p>
          ) : (
            <form
              className="id-row"
              onSubmit={async (event) => {
                event.preventDefault()
                const reason = String(new FormData(event.currentTarget).get('reason') ?? '').trim()
                if (!reason || busy) return
                const request =
                  pending ??
                  ({
                    action: 'review',
                    taskId: task.taskId,
                    commandId: crypto.randomUUID(),
                    reason,
                  } as const)
                if (request.taskId !== task.taskId) return
                remember(request)
                setBusy(true)
                try {
                  await kitchen(token, request)
                  reload((n) => n + 1)
                } catch {
                  setFailed(true)
                } finally {
                  setBusy(false)
                }
              }}
            >
              <input
                required
                pattern=".*\S.*"
                name="reason"
                maxLength={160}
                aria-label={label('核实结果', 'Review notes')}
                placeholder={label('核实结果', 'Review notes')}
                defaultValue={pending?.taskId === task.taskId ? pending.reason : ''}
                readOnly={!!pending}
              />
              <button type="submit" disabled={busy || (!!pending && pending.taskId !== task.taskId)}>
                {pending?.taskId === task.taskId
                  ? label('重试原登记', 'Retry review')
                  : label('确认核实', 'Record review')}
              </button>
            </form>
          )}
        </section>
      ))}
    </details>
  )
}
