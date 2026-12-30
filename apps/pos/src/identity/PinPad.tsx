import { useLayoutEffect, useRef, useState } from 'react'
import type { PinLength } from '@dinehalo/contracts'
import './pin.css'

export type PinPadProps = {
  language: 'zh' | 'tw' | 'en'
  mode: 'login' | 'approval'
  length: PinLength
  disabled?: boolean
  titleText?: string
  submitText?: string
  onSubmit: (pin: string) => Promise<void>
}

const labels = {
  zh: [
    '请输入员工 PIN',
    '请输入经理 PIN',
    '清除',
    '退格',
    '批准并执行',
    '验证未完成，请核对后重试',
    '正在验证',
  ],
  tw: [
    '請輸入員工 PIN',
    '請輸入經理 PIN',
    '清除',
    '退格',
    '批准並執行',
    '驗證未完成，請核對後重試',
    '正在驗證',
  ],
  en: [
    'Enter staff PIN',
    'Enter manager PIN',
    'Clear',
    'Backspace',
    'Approve and execute',
    'Unable to verify. Check and try again.',
    'Verifying',
  ],
} as const

// Key the parent by session or approval request when changing operators or business context.
export function PinPad(props: PinPadProps) {
  return <Entry key={[props.mode, props.length, !!props.disabled].join('-')} {...props} />
}

function Entry({ language, length, mode, disabled, onSubmit, titleText, submitText }: PinPadProps) {
  const [login, approval, clear, backspace, approve, error, working] = labels[language]
  const title = titleText ?? (mode === 'login' ? login : approval)
  const box = useRef<HTMLDivElement>(null)
  const secret = useRef('')
  const busy = useRef(false)
  const [size, setSize] = useState(0)
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  useLayoutEffect(() => {
    box.current?.focus()
    return () => {
      secret.current = ''
    }
  }, [])

  async function submit() {
    if (disabled || busy.current || secret.current.length !== length) return
    busy.current = true
    setPending(true)
    setSize(0)
    try {
      const request = onSubmit(secret.current)
      secret.current = ''
      await request
    } catch {
      setFailed(true)
    } finally {
      secret.current = ''
      busy.current = false
      setPending(false)
      box.current?.focus()
    }
  }

  function press(key: string) {
    if (disabled || busy.current) return
    setFailed(false)
    if (key === 'Delete') secret.current = ''
    else if (key === 'Backspace') secret.current = secret.current.slice(0, -1)
    else if (/^[0-9]$/.test(key) && secret.current.length < length) secret.current += key
    setSize(secret.current.length)
    if (mode === 'login' && secret.current.length === length) void submit()
  }

  return (
    <div
      className="pin-pad"
      tabIndex={-1}
      role="group"
      ref={box}
      aria-label={title}
      aria-busy={pending}
      onKeyDown={(event) => {
        if (
          event.ctrlKey ||
          event.altKey ||
          event.metaKey ||
          !/^(?:[0-9]|Delete|Backspace)$/.test(event.key)
        )
          return
        event.preventDefault()
        event.stopPropagation()
        if (!event.repeat) press(event.key)
      }}
    >
      <h2>{title}</h2>
      <div role="status" aria-live="polite">
        {pending ? (
          working
        ) : (
          <>
            <span aria-hidden="true">
              {'● '.repeat(size)}
              {'○ '.repeat(length - size)}
            </span>
            <span className="sr-only">
              {size} / {length}
            </span>
          </>
        )}
      </div>
      <div className="pin-keys">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'Delete', '0', 'Backspace'].map((key) => (
          <button type="button" key={key} disabled={disabled || pending} onClick={() => press(key)}>
            {key === 'Delete' ? clear : key === 'Backspace' ? backspace : key}
          </button>
        ))}
      </div>
      {mode === 'approval' && (
        <button
          type="button"
          className="primary"
          disabled={disabled || pending || size !== length}
          onClick={() => void submit()}
        >
          {submitText ?? approve}
        </button>
      )}
      {failed && <div role="alert">{error}</div>}
    </div>
  )
}
