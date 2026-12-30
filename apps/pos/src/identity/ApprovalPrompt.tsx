import { useEffect, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import type { State } from '@dinehalo/contracts'
import { type Review } from './review.ts'
import { useStation } from './Station.tsx'
import { PinPad } from './PinPad.tsx'
import { usePreferences } from '../preferences.ts'

type Station = NonNullable<ReturnType<typeof useStation>>
type Ticket = Review & { id: string; expiresAt: number; resolve: (id?: string) => void }
type Result =
  { ok: true; id: string; expiresAt: number; name: string } | { ok: false; error: { code: string } }
async function post(station: Station, body: object): Promise<Result> {
  try {
    const response = await station.access('/api/approval', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(7000),
    })
    return await response.json()
  } catch {
    return { ok: false, error: { code: 'UNAVAILABLE' } }
  }
}
export function useApproval(state: State | undefined, offline: boolean) {
  const station = useStation()
  const [ticket, set] = useState<Ticket>()
  const [failure, fail] = useState('')
  const busy = useRef(false)
  const active = useRef<Ticket | undefined>(undefined)
  function finish(id?: string) {
    const request = active.current
    if (!station || !request) return
    active.current = undefined
    if (!id) void post(station, { action: 'cancel', id: request.id })
    request.resolve(id)
    set(undefined)
  }
  useEffect(() => () => finish(), [station])
  async function request(review: Review) {
    if (!station || busy.current || offline) return
    busy.current = true
    fail('')
    try {
      const r = await post(station, {
        action: 'begin',
        route: review.route,
        input: JSON.parse(review.body),
        scopes: review.scopes,
      })
      if (!r.ok) {
        fail(r.error.code)
        return
      }
      if (!station.current()) return
      return await new Promise<string | undefined>((resolve) => {
        active.current = { ...review, id: r.id, expiresAt: r.expiresAt, resolve }
        set(active.current)
      })
    } finally {
      busy.current = false
    }
  }
  return {
    request,
    failure,
    clear: () => fail(''),
    dialog:
      ticket && station && state ? (
        <Prompt
          key={ticket.id}
          station={station}
          ticket={ticket}
          offline={offline}
          stale={!ticket.fresh(state)}
          finish={finish}
        />
      ) : null,
  }
}

function Prompt({
  ticket,
  station,
  offline,
  stale,
  finish,
}: {
  ticket: Ticket
  station: Station
  offline: boolean
  stale: boolean
  finish: (id?: string) => void
}) {
  const [verified, set] = useState<{ name: string; expiresAt: number }>()
  const [now, tick] = useState(Date.now)
  const [error, fail] = useState('')
  const lang = usePreferences().language
  const t = (zh: string, en: string) => (lang === 'en' ? en : zh)
  const names = {
    manager: t('经理或店主', 'Manager or owner'),
    receiver: t('接收人', 'Receiving server'),
    assistance: t('负责人或经理', 'Assigned server or manager'),
    restock: t('确认未制作并返还库存', 'Confirm unprepared and restore stock'),
  }
  const left = Math.max(0, Math.ceil(((verified?.expiresAt ?? ticket.expiresAt) - now) / 1000))
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 200)
    return () => clearInterval(timer)
  }, [])
  useEffect(() => {
    if (stale || offline) {
      finish()
    }
  }, [offline, stale])
  async function verify(pin: string) {
    fail('')
    const result = await post(station, { action: 'verify', id: ticket.id, pin })
    tick(Date.now())
    if (result.ok) set({ name: result.name, expiresAt: result.expiresAt })
    else fail(result.error.code)
  }
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) finish()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content
          aria-describedby={undefined}
          className="modal id-approval"
          onOpenAutoFocus={(e) => e.preventDefault()}
        >
          <section>
            <Dialog.Title>
              {t('逐笔批准', 'Review approval')} · {ticket.title}
            </Dialog.Title>
            <p>
              {t('操作员', 'Operator')} · {station.session.displayName}
            </p>
            <p>
              {t('需要验证', 'Required')} · {ticket.scopes.map((s) => names[s]).join(' + ')}
            </p>
            <div className="id-impact">
              {ticket.lines.map((line, i) => (
                <p key={i}>{line}</p>
              ))}
            </div>
            <p>
              {verified ? t('确认剩余时间', 'Time to confirm') : t('验证剩余时间', 'Time to verify')} ·{' '}
              {left} s
            </p>
            {error && (
              <p role="alert">
                {error === 'UNAVAILABLE'
                  ? t('连接中断，请重新申请', 'Connection lost. Request again.')
                  : error === 'BLOCKED'
                    ? t('尝试过多，请稍后再试', 'Too many attempts. Try again later.')
                    : t(
                        '验证未通过，请核对权限和 PIN',
                        'Verification failed. Check permissions and PIN.',
                      )}
              </p>
            )}
            <button className="secondary" onClick={() => finish()}>
              {t('取消批准', 'Cancel approval')}
            </button>
          </section>
          {!left ? (
            <p role="alert">
              {t('批准已超时，请取消并重新申请', 'Approval expired. Cancel and request again.')}
            </p>
          ) : verified ? (
            <section>
              <h2>
                {t('批准人', 'Approver')} · {verified.name}
              </h2>
              <button
                className="primary"
                disabled={offline || stale}
                onClick={() => {
                  if (Date.now() < verified.expiresAt) finish(ticket.id)
                }}
              >
                {t('批准并执行', 'Approve and execute')}
              </button>
            </section>
          ) : (
            <PinPad
              mode="approval"
              length={station.pinLength}
              language={lang}
              onSubmit={verify}
              submitText={t('验证身份', 'Verify PIN')}
              titleText={
                ticket.scopes.includes('receiver')
                  ? t('请输入接收人 PIN', 'Enter receiving server PIN')
                  : ticket.scopes.includes('assistance') && !ticket.scopes.includes('manager')
                    ? t('请输入负责人或经理 PIN', 'Assigned server or manager PIN')
                    : t('请输入经理 PIN', 'Enter manager PIN')
              }
            />
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
