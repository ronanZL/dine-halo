import { useState } from 'react'
import type { EmployeeView, EmployeeRole, PinLength } from '@dinehalo/contracts'
import type { Action } from './useIdentity.ts'

export type Labels = (zh: string, en: string) => string
export function roleName(role: EmployeeRole, t: Labels) {
  return {
    owner: t('店主', 'Owner'),
    manager: t('经理', 'Manager'),
    cashier: t('收银员', 'Cashier'),
    server: t('服务员', 'Server'),
    kitchen: t('厨房', 'Kitchen'),
    expo: t('出餐', 'Expo'),
  }[role]
}
export type FormChoice =
  | { kind: 'setup' | 'recover' | 'changePin' | 'create' | 'issuePair' | 'pair' | 'resize' }
  | { kind: 'update' | 'reset' | 'disable' | 'forceLogout'; person: EmployeeView }
  | { kind: 'unblock'; deviceId: string; name: string }

type Props = {
  t: Labels
  form: FormChoice
  length: PinLength
  owner: boolean
  affected: number
  temporary: boolean
  pending: boolean
  clearError: () => void
  cancel?: () => void
  run: (action: Action) => Promise<void>
}

function newPinIssue(value: string, length: PinLength) {
  if (/[^0-9]/.test(value)) return 'digits'
  if (value.length !== length) return 'length'
  if (/^(.)\1+$/.test(value)) return 'same'
  if ('0123456789'.includes(value)) return 'ascending'
  if ('9876543210'.includes(value)) return 'descending'
}

function randomPin(length: PinLength) {
  for (;;) {
    const digits = crypto.getRandomValues(new Uint8Array(length))
    if (digits.some((n) => n >= 250)) continue
    const value = Array.from(digits, (n) => String(n % 10)).join('')
    if (!newPinIssue(value, length)) return value
  }
}

export function AccountForm({
  form,
  length,
  owner,
  affected,
  temporary,
  pending,
  clearError,
  t,
  cancel,
  run,
}: Props) {
  const kind = form.kind
  const person = 'person' in form ? form.person : undefined
  const labels = {
    setup: t('创建店主账号', 'Create owner account'),
    recover: t('恢复店主账号', 'Recover owner account'),
    pair: t('配对本机', 'Pair this device'),
    issuePair: t('生成配对码', 'Issue pairing code'),
    changePin: temporary ? t('首次登录请修改 PIN', 'Change temporary PIN') : t('修改 PIN', 'Change PIN'),
    create: t('新增员工', 'Add employee'),
    update: t('编辑员工', 'Edit employee'),
    reset: person?.active ? t('重置 PIN', 'Reset PIN') : t('恢复员工', 'Reactivate employee'),
    forceLogout: t('强制退出', 'Sign out employee'),
    disable: t('停用员工', 'Disable employee'),
    unblock: t('解除限制', 'Unblock device'),
    resize: t('切换 PIN 长度', 'Change PIN length'),
  }
  const admin = ['create', 'update', 'reset', 'disable', 'forceLogout', 'unblock', 'resize'].includes(
    kind,
  )
  const sets = kind === 'reset' || kind === 'create'
  const [initial, setInitial] = useState(true)
  const [generated, setGenerated] = useState('')
  const [kitchen, setKitchen] = useState(person?.role === 'kitchen')
  const [stationIssue, setStationIssue] = useState('')
  const next: PinLength = kind === 'resize' ? (length === 4 ? 6 : 4) : length
  const reasons = {
    digits: t('只能使用数字 0–9', 'Use digits 0–9 only'),
    length: t('请输入 ' + next + ' 位数字', 'Enter exactly ' + next + ' digits'),
    same: t('数字不能全部相同', 'Digits cannot all be the same'),
    ascending: t('数字不能连续递增', 'Avoid consecutive ascending digits'),
    descending: t('数字不能连续递减', 'Avoid consecutive descending digits'),
    mismatch: t('两次输入的 PIN 不一致', 'PINs do not match'),
  }
  const [issue, setIssue] = useState<{ field: 'newPin' | 'confirm'; reason: keyof typeof reasons }>()
  function clearPinFeedback() {
    setIssue(undefined)
    setGenerated('')
    clearError()
  }
  const field = (name: string, label: string, n: number) => {
    const setting = name === 'newPin' || name === 'confirm'
    const invalid = issue?.field === name
    return (
      <label>
        {label}
        <input
          name={name}
          type="password"
          inputMode="numeric"
          autoComplete="new-password"
          {...(setting
            ? {
                'aria-required': true,
                'aria-invalid': invalid,
                'aria-describedby': invalid ? 'pin-error pin-rules' : 'pin-rules',
              }
            : { required: true, minLength: n, maxLength: n, pattern: '[0-9]{' + n + '}' })}
          placeholder={t(n + ' 位数字', n + ' digits')}
        />
      </label>
    )
  }
  function submit(el: HTMLFormElement) {
    const fields = new FormData(el)
    const read = (name: string) => String(fields.get(name) ?? '').trim()
    const name = read('name')
    const code = read('code')
    const pin = {
      newPin: String(fields.get('newPin') ?? ''),
      confirm: String(fields.get('confirm') ?? ''),
    }
    if (fields.has('newPin')) {
      const problem = newPinIssue(pin.newPin, next)
      if (problem || pin.newPin !== pin.confirm) {
        const field = problem ? 'newPin' : 'confirm'
        const confirmIssue = newPinIssue(pin.confirm, next)
        const reason =
          problem ?? (confirmIssue === 'digits' || confirmIssue === 'length' ? confirmIssue : 'mismatch')
        setIssue({ field, reason })
        const input = el.elements.namedItem(field) as HTMLInputElement
        input.focus()
        input.select()
        return
      }
    }
    const adminData = { adminPin: read('adminPin'), reason: read('reason') }
    const role = read('role') as Exclude<EmployeeRole, 'owner'>
    const stations = String(fields.get('stations') ?? '')
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (role === 'kitchen') {
      const error =
        !stations.length || stations.length > 32
          ? t('请填写 1–32 个档口', 'Enter 1–32 stations')
          : stations.some((s) => /\s/.test(s) || Array.from(s).length > 48)
            ? t(
                '档口代码最多 48 个字符，不能有空格',
                'Use at most 48 characters per station, without spaces',
              )
            : new Set(stations).size !== stations.length
              ? t('档口不可重复', 'Remove duplicate stations')
              : ''
      if (error) {
        setStationIssue(error)
        el.querySelector('textarea')?.focus()
        return
      }
    }
    const assignment = role === 'kitchen' ? ({ role, stations } as const) : { role }
    const action = (): Action => {
      switch (form.kind) {
        case 'setup':
          return { action: 'setup', name, ...pin }
        case 'recover':
          return { action: 'recover', code, ...pin }
        case 'pair':
          return { action: 'pair', code }
        case 'issuePair':
          return { action: 'issuePair', name }
        case 'changePin':
          return { action: 'changePin', pin: read('pin'), ...pin }
        case 'create':
          return { action: 'create', name, ...assignment, temporary: initial, ...pin, ...adminData }
        case 'reset':
          return {
            action: 'reset',
            employeeId: form.person.id,
            temporary: initial,
            ...pin,
            ...adminData,
          }
        case 'update':
          return { action: 'update', employeeId: form.person.id, name, ...assignment, ...adminData }
        case 'disable':
        case 'forceLogout':
          return { action: form.kind, employeeId: form.person.id, ...adminData }
        case 'unblock':
          return { action: 'unblock', deviceId: form.deviceId, ...adminData }
        case 'resize':
          return { action: 'resize', length: next, ...pin, ...adminData }
      }
    }
    setIssue(undefined)
    setGenerated('')
    const input = action()
    el.querySelectorAll<HTMLInputElement>('input[type=password],input[inputmode=numeric]').forEach(
      (node) => (node.value = ''),
    )
    void run(input)
  }
  return (
    <form
      className="id-card id-form"
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault()
        submit(e.currentTarget)
      }}
    >
      <h2>{labels[kind]}</h2>
      {kind === 'pair' && (
        <>
          <div className="id-pair-help">
            <strong>{t('如何获取配对码？', 'How do I get a pairing code?')}</strong>
            <p>
              {t(
                '请店主或经理在已配对的收银终端登录，依次打开',
                'Ask an owner or manager to sign in on a paired terminal and open',
              )}
            </p>
            <b>
              {t('员工与设备 → 设备管理 → 生成配对码', 'Staff & devices → Devices → Issue pairing code')}
            </b>
            <p>
              {t(
                '输入新设备名称，将生成的 6 位配对码填在下方。配对码在 5 分钟内有效，只能使用一次。',
                'Enter a name for this device there, then enter the 6-digit code below. It expires in 5 minutes and works only once.',
              )}
            </p>
          </div>
          <p className="id-pin-rules">
            {t(
              '日常使用建议打开普通窗口。关闭所有隐私窗口后，需要重新配对。',
              'Use a regular window for daily use. Closing all private windows removes the pairing.',
            )}
          </p>
        </>
      )}
      {person && (
        <p>
          {person.name} · {roleName(person.role, t)} · {person.id}
        </p>
      )}
      {form.kind === 'unblock' && <p>{form.name}</p>}
      {kind === 'resize' && (
        <p>
          {t('仅打烊后可更改。受影响账号数', 'Only after closing. Affected accounts')} {affected} ·{' '}
          {length} → {next}
          <br />
          {t(
            '先设置店主新 PIN。其余在用员工将收到临时 PIN，所有登录会话失效。',
            'Set the new owner PIN. Other active employees receive temporary PINs. All sessions end.',
          )}
        </p>
      )}
      <fieldset disabled={pending}>
        {['setup', 'create', 'update', 'issuePair'].includes(kind) && (
          <label>
            {kind === 'issuePair' ? t('新设备名称', 'Device name') : t('姓名', 'Name')}
            <input name="name" required maxLength={48} defaultValue={person?.name} />
          </label>
        )}
        {kind === 'recover' && (
          <label>
            {t('离线恢复码', 'Offline recovery code')}
            <input
              type="password"
              name="code"
              required
              minLength={16}
              maxLength={128}
              autoComplete="off"
            />
          </label>
        )}
        {kind === 'pair' && field('code', t('配对码', 'Pairing code'), 6)}
        {(kind === 'create' || kind === 'update') && (
          <label>
            {t('岗位', 'Role')}
            <select
              name="role"
              defaultValue={person?.role ?? 'server'}
              onChange={(event) => {
                setKitchen(event.target.value === 'kitchen')
                setStationIssue('')
                clearError()
              }}
            >
              <option value="server">{roleName('server', t)}</option>
              <option value="cashier">{roleName('cashier', t)}</option>
              <option value="kitchen">{roleName('kitchen', t)}</option>
              <option value="expo">{roleName('expo', t)}</option>
              {owner && <option value="manager">{roleName('manager', t)}</option>}
            </select>
          </label>
        )}
        {(kind === 'create' || kind === 'update') && kitchen && (
          <>
            <label>
              {t('授权档口', 'Authorized stations')}
              <textarea
                name="stations"
                rows={3}
                required
                aria-describedby={stationIssue ? 'station-rules station-error' : 'station-rules'}
                aria-invalid={!!stationIssue}
                defaultValue={person?.stations?.join('\n')}
                onChange={() => {
                  setStationIssue('')
                  clearError()
                }}
              />
            </label>
            <p className="id-pin-rules" id="station-rules">
              {t(
                '每行一个档口代码，最多 32 个。保存后员工需重新登录。',
                'Enter one station code per line, up to 32. Staff must sign in again after changes.',
              )}
            </p>
            {stationIssue && (
              <p role="alert" id="station-error">
                {stationIssue}
              </p>
            )}
          </>
        )}
        {kind === 'changePin' && field('pin', t('当前 PIN', 'Current PIN'), length)}
        {sets && (
          <div className="id-row">
            <label className="id-row">
              <input
                type="checkbox"
                checked={initial}
                onChange={(e) => {
                  setInitial(e.target.checked)
                  clearPinFeedback()
                }}
              />
              {t('临时 PIN，首次登录须修改', 'Temporary PIN, change at first login')}
            </label>
            {initial && (
              <button
                type="button"
                className="secondary"
                onClick={(e) => {
                  const value = randomPin(next)
                  const el = e.currentTarget.form!
                  for (const k of ['newPin', 'confirm'])
                    (el.elements.namedItem(k) as HTMLInputElement).value = value
                  clearPinFeedback()
                  setGenerated(value)
                }}
              >
                {t('随机生成', 'Generate')}
              </button>
            )}
          </div>
        )}
        {generated && (
          <p>
            {t('临时 PIN', 'Temporary PIN')} <strong>{generated}</strong>
          </p>
        )}
        {(sets || ['setup', 'recover', 'changePin', 'resize'].includes(kind)) && (
          <>
            <p className="id-pin-rules" id="pin-rules">
              {t(
                '请设置 ' + next + ' 位数字 PIN。数字不能全部相同，也不能连续递增或递减。',
                'Use ' +
                  next +
                  ' digits. Avoid identical digits and consecutive ascending or descending sequences.',
              )}
              {kind !== 'setup' &&
                t(
                  '同店在用或保留期内的 PIN 不可重复使用。',
                  ' PINs in use or reserved at this store are unavailable.',
                )}
            </p>
            <div className="id-columns" key={String(initial)} onInput={clearPinFeedback}>
              {field('newPin', t('新 PIN', 'New PIN'), next)}
              {field('confirm', t('确认新 PIN', 'Confirm new PIN'), next)}
            </div>
            {issue && (
              <p id="pin-error" role="alert">
                {reasons[issue.reason]}
              </p>
            )}
          </>
        )}
        {admin && (
          <>
            <label>
              {t('原因', 'Reason')}
              <input name="reason" required maxLength={160} />
            </label>
            {field('adminPin', t('管理人员 PIN', 'Administrator PIN'), length)}
          </>
        )}
        <div className="id-row">
          {cancel && (
            <button className="secondary" type="button" onClick={cancel}>
              {t('取消', 'Cancel')}
            </button>
          )}
          <button
            className="primary"
            type="submit"
            data-save={kind === 'create' || kind === 'update' ? true : undefined}
          >
            {kind === 'create'
              ? t('确认新增', 'Confirm addition')
              : kind === 'changePin'
                ? t('确认修改', 'Confirm change')
                : labels[kind]}
          </button>
        </div>
      </fieldset>
    </form>
  )
}
