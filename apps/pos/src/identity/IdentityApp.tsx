import * as Dialog from '@radix-ui/react-dialog'
import type { KitchenTarget } from '../kitchen/Board.tsx'
import { SettingsAccess } from './SettingsAccess.ts'
import { DeviceSettings, homes, type DeviceEdit } from './DeviceSettings.tsx'
type Tab = 'team' | 'devices' | 'audit' | 'kitchen' | 'board' | 'jobs' | 'packing'
import { useState, useEffect } from 'react'
import { LockKeyhole, ShieldCheck, Users, Monitor, History } from 'lucide-react'
import { PinPad } from './PinPad.tsx'
import { AccountForm, roleName, type FormChoice, type Labels } from './AccountForm.tsx'
import { useIdentity, type Snapshot, type Failure } from './useIdentity.ts'
import { LanguageMenu } from '../LanguageMenu.tsx'
import { usePreferences } from '../preferences.ts'
import { t as translate } from '../translate.ts'
import { App } from '../App.tsx'
import { Station } from './Station.tsx'
import { LegacyKitchen } from './LegacyKitchen.tsx'
import { KitchenConfigEditor } from '../kitchen/Config.tsx'
import { KitchenBoard, PrintConsole } from '../kitchen/Board.tsx'
import { Pack } from '../kitchen/Pack.tsx'
import './identity.css'

function message({ error, retryAfterMs }: Failure, t: Labels) {
  const messages = {
    INVALID: t('请核对输入内容', 'Check your entries'),
    UNAVAILABLE: t(
      '无法连接门店。请先核对操作结果。',
      'Store unavailable. Verify the last action before retrying.',
    ),
    UNPAIRED: t('本机需要重新配对', 'Pair this device again'),
    UNAUTHENTICATED: t('请重新验证身份', 'Please sign in again'),
    SESSION_REPLACED: t(
      '账号已在另一台设备登录，本机已锁屏。',
      'Your account signed in on another device. This terminal is locked.',
    ),
    FORBIDDEN: t('没有操作权限', 'Permission denied'),
    CONFLICT: t('信息已变化，请刷新核对', 'Information changed. Refresh and verify.'),
    PIN_UNAVAILABLE: t('该 PIN 不可用，请换一个', 'Choose another PIN'),
    PIN_INVALID: t('PIN 无效，请重新输入', 'Invalid PIN. Try again.'),
    BLOCKED: t('尝试次数过多，请稍后重试', 'Too many attempts. Try again later.'),
    DAY_ACTIVE: t('请在打烊且无待核交易后操作', 'Close the day and verify pending transactions first.'),
    UPGRADE_REQUIRED: t('请升级收银终端', 'Please upgrade this terminal'),
  }
  return (
    (messages[error] ?? messages.INVALID) +
    (retryAfterMs ? ' · ' + Math.ceil(retryAfterMs / 1000) + ' s' : '')
  )
}

export function IdentityApp({ store = false }: { store?: boolean }) {
  const [pane, selectPane] = useState<number | null>(null)
  const [kitchen, openKitchen] = useState<KitchenTarget>()
  const [dashboard, show] = useState(false)
  const state = useIdentity(store, dashboard)
  const { view, error, remaining, lock, revision, pending, run } = state
  const { language } = usePreferences()
  const english = language === 'en'
  const t: Labels = (zh, en) => (english ? en : translate(zh))
  const person = view?.session
  const restricted = person?.role === 'kitchen' || person?.role === 'expo'
  const [tab, setTab] = useState<Tab>('team')
  useEffect(() => {
    if (!person) {
      openKitchen(undefined)
      selectPane(null)
      show(false)
      setTab('team')
    }
  }, [person])
  const warning = remaining > 0 && (
    <div className={store ? 'id-lock-banner' : 'id-banner'} role="status">
      {t('即将锁屏，触摸继续', 'Touch to stay signed in')} · {remaining} s
    </div>
  )
  if (store && !restricted && !dashboard && !state.issue && person && !view?.temporary && state.bearer)
    return (
      <Station
        events={state.events}
        key={revision + JSON.stringify(person.policy)}
        manage={(target) => {
          setTab(target ?? 'team')
          show(true)
        }}
        session={person}
        pinLength={view!.length}
        token={state.bearer}
        lock={() => lock()}
        logout={state.logout}
      >
        <SettingsAccess.Provider
          value={{
            pane,
            select: selectPane,
            pending,
            render: (target) => (
              <div className="identity settings-staff">
                {error && <p role="alert">{message(error, t)}</p>}
                <Workspace
                  embedded
                  store={store}
                  state={state}
                  view={view!}
                  t={t}
                  language={language}
                  tab={target}
                  setTab={(next) => {
                    setTab(next)
                    show(true)
                  }}
                  key={target}
                />
              </div>
            ),
          }}
        >
          <App disconnected={state.disconnected} openKitchen={openKitchen} />
          {kitchen && (
            <Dialog.Root
              open
              onOpenChange={(open) => {
                if (!open) openKitchen(undefined)
              }}
            >
              <Dialog.Portal>
                <Dialog.Content className="identity kitchen-focus" aria-describedby={undefined}>
                  <header className="id-row">
                    <Dialog.Title>
                      {kitchen === 'printing' ? t('打印异常', 'Print issues') : t('厨房', 'Kitchen')}
                    </Dialog.Title>
                    <Dialog.Close className="primary id-end">
                      {t('返回收银', 'Back to POS')}
                    </Dialog.Close>
                  </header>
                  {kitchen === 'printing' ? (
                    (person.role === 'owner' || person.role === 'manager') && (
                      <PrintConsole token={state.bearer} t={t} initialExceptions />
                    )
                  ) : (
                    <KitchenBoard
                      token={state.bearer}
                      t={t}
                      session={person}
                      english={english}
                      initialFilter={kitchen}
                    />
                  )}
                </Dialog.Content>
              </Dialog.Portal>
            </Dialog.Root>
          )}
        </SettingsAccess.Provider>
        {warning}
      </Station>
    )
  return (
    <main className="identity">
      <header className="id-row">
        <strong className="id-row">
          <ShieldCheck aria-hidden /> DineHalo
        </strong>
        <span>{restricted ? roleName(person.role, t) : t('员工与设备', 'Staff & devices')}</span>
        <div className="id-row id-end">
          {store && !restricted && person && !view?.temporary && !state.issue && (
            <button
              disabled={pending}
              className="primary"
              onClick={() => {
                state.dismiss()
                show(false)
              }}
            >
              {t('返回收银', 'Back to POS')}
            </button>
          )}
          {person && (
            <>
              <button type="button" onClick={() => lock()}>
                <strong>{person.displayName}</strong> · {roleName(person.role, t)}
              </button>
              <button type="button" className="secondary" onClick={() => lock()}>
                <LockKeyhole size={18} />
                {t('锁屏', 'Lock')}
              </button>
            </>
          )}
          <LanguageMenu />
        </div>
      </header>
      {view?.securityAlert && (person?.role === 'manager' || person?.role === 'owner') && (
        <div role="alert">
          {t(
            '多台终端连续验证失败，请核对设备和操作记录。',
            'Repeated verification failures on multiple devices. Review devices and activity.',
          )}
        </div>
      )}
      {warning}
      {restricted && state.disconnected && (
        <div role="alert">
          {t('无法连接门店，请等待重新登录。', 'Disconnected. Sign in again after reconnection.')}
        </div>
      )}
      {error && (
        <div role="alert">
          {message(error, t)}
          {(!view || ['UNAVAILABLE', 'UNPAIRED', 'CONFLICT'].includes(error.error)) && (
            <button type="button" disabled={pending} onClick={() => void run({ action: 'status' })}>
              {t('刷新', 'Refresh')}
            </button>
          )}
        </div>
      )}
      {!view && !error && <p role="status">{t('正在连接门店…', 'Connecting to store…')}</p>}
      {view && !(restricted && state.disconnected) && (
        <Workspace
          store={store}
          tab={tab}
          setTab={setTab}
          key={revision}
          state={state}
          view={view}
          t={t}
          language={language}
        />
      )}
    </main>
  )
}

function Workspace({
  embedded = false,
  store,
  tab,
  setTab,
  state,
  view,
  t,
  language,
}: {
  embedded?: boolean
  store: boolean
  tab: Tab
  setTab: (t: Tab) => void
  state: ReturnType<typeof useIdentity>
  view: Snapshot
  t: Labels
  language: ReturnType<typeof usePreferences>['language']
}) {
  const { issue, pending, run, dismiss } = state
  const [form, setForm] = useState<FormChoice>()
  const [edit, select] = useState<DeviceEdit>()
  const cancelPair = (
    <button className="secondary" disabled={pending} onClick={() => void run({ action: 'cancelPair' })}>
      {t('取消配对码', 'Cancel pairing code')}
    </button>
  )
  if (edit)
    return (
      <DeviceSettings
        edit={edit}
        t={t}
        pending={pending}
        run={run}
        cancel={() => {
          select(undefined)
          dismiss()
        }}
      />
    )
  const session = view.session
  const owner = session?.role === 'owner'
  const manager = owner || session?.role === 'manager'
  const open = (choice: FormChoice) => {
    dismiss()
    setForm(choice)
  }
  const employees = view.employees ?? []
  const deviceTime = (ms: number | null) =>
    ms ? new Date(ms).toLocaleString({ en: 'en-US', tw: 'zh-TW', zh: 'zh-CN' }[language]) : '—'
  if (issue?.temporaryPins) {
    const pins = issue.temporaryPins
    return (
      <section className="id-card id-distribution">
        <h2 id="temporary-title">{t('员工临时 PIN', 'Temporary PINs')}</h2>
        {pins.length ? (
          <>
            <p>
              {t(
                '请按姓名和编号核对，逐人私下发放。首次登录须修改 PIN，关闭后不再显示此清单。',
                'Check each name and ID before sharing privately. Staff must change their PIN at first sign-in. This list appears only once.',
              )}
            </p>
            <div className="id-pin-list">
              <table aria-labelledby="temporary-title">
                <thead>
                  <tr>
                    <th scope="col">{t('员工姓名 / 编号', 'Employee / ID')}</th>
                    <th scope="col">{t('岗位', 'Role')}</th>
                    <th scope="col">{t('临时 PIN', 'Temporary PIN')}</th>
                  </tr>
                </thead>
                <tbody>
                  {pins.map((item) => (
                    <tr key={item.id}>
                      <th scope="row">
                        <strong>{item.name}</strong>
                        <small>{item.id}</small>
                      </th>
                      <td>{roleName(item.role, t)}</td>
                      <td>{item.pin}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          <p>
            {t(
              'PIN 长度已更新，没有其他在用员工需要领取临时 PIN。',
              'PIN length updated. No other active employees need temporary PINs.',
            )}
          </p>
        )}
        <button type="button" className="primary" onClick={dismiss}>
          {pins.length ? t('已安全保存', 'Saved securely') : t('返回登录', 'Back to sign in')}
        </button>
      </section>
    )
  }
  if (issue)
    return (
      <section className="id-card">
        <h2>
          {issue.pairCode
            ? t('设备配对码', 'Device pairing code')
            : t('店主恢复码', 'Owner recovery code')}
        </h2>
        <p>
          {issue.pairCode
            ? t('请在 5 分钟内使用一次。', 'Use once within 5 minutes.')
            : t(
                '请离线安全保存，关闭后不再显示。',
                'Store securely offline. These details will not appear again.',
              )}
        </p>
        {issue.pairCode && cancelPair}
        <code>{issue.pairCode ?? issue.recoveryCode}</code>
        <button type="button" className="primary" onClick={dismiss}>
          {t('已安全保存', 'Saved securely')}
        </button>
      </section>
    )
  const selected: FormChoice | undefined =
    form ??
    (!view.initialized
      ? { kind: 'setup' }
      : view.temporary
        ? { kind: 'changePin' }
        : !view.paired
          ? { kind: 'pair' }
          : undefined)
  if (selected)
    return (
      <>
        <AccountForm
          clearError={dismiss}
          t={t}
          form={selected}
          length={view.length}
          owner={owner}
          affected={employees.filter((e) => e.active).length}
          temporary={!!view.temporary}
          pending={pending}
          run={run}
          {...(form
            ? {
                cancel: () => {
                  setForm(undefined)
                  dismiss()
                },
              }
            : {})}
        />
        {selected.kind === 'pair' && (
          <button type="button" onClick={() => open({ kind: 'recover' })}>
            {t('恢复店主账号', 'Recover owner account')}
          </button>
        )}
      </>
    )
  if (!session)
    return (
      <section className="id-signin">
        <PinPad
          mode="login"
          key={language}
          language={language}
          length={view.length}
          onSubmit={async (pin) => {
            await run({ action: 'login', pin })
          }}
        />
        <button type="button" disabled={pending} onClick={() => open({ kind: 'recover' })}>
          {t('恢复店主账号', 'Recover owner account')}
        </button>
      </section>
    )
  const canPack = manager || session.role === 'expo' || session.role === 'cashier'
  const packingLink = store && canPack && tab !== 'packing' && (
    <button type="button" className="secondary" onClick={() => setTab('packing')}>
      {t('出餐核对', 'Packing')}
    </button>
  )
  if (
    store &&
    state.bearer &&
    (tab === 'board' || (tab === 'jobs' && manager) || (tab === 'packing' && canPack))
  )
    return (
      <section className="id-dashboard">
        {!embedded && (
          <>
            <div className="id-row">
              <button className="secondary" onClick={() => setTab('team')}>
                {t('返回账号', 'Back to account')}
              </button>
              {packingLink}
              {tab !== 'board' && (
                <button className="secondary" onClick={() => setTab('board')}>
                  {t('进入厨显', 'Kitchen display')}
                </button>
              )}
              {manager && tab !== 'jobs' && (
                <button className="secondary" onClick={() => setTab('jobs')}>
                  {t('打印任务', 'Print jobs')}
                </button>
              )}
            </div>
          </>
        )}
        {tab === 'packing' ? (
          <Pack token={state.bearer} role={session.role} t={t} english={language === 'en'} />
        ) : tab === 'board' ? (
          <KitchenBoard token={state.bearer} session={session} t={t} english={language === 'en'} />
        ) : (
          <PrintConsole token={state.bearer} t={t} />
        )}
      </section>
    )
  const boardLink = store && (
    <button className="primary" onClick={() => setTab('board')}>
      {t('进入厨显', 'Kitchen display')}
    </button>
  )
  if (session.role === 'kitchen' || session.role === 'expo')
    return (
      <section className="id-card id-stations">
        <h1>{t('授权档口', 'Authorized stations')}</h1>
        <ul className="id-row">
          {session.role === 'expo' ? (
            <li>{t('全部档口', 'All stations')}</li>
          ) : (
            session.stations?.map((code) => <li key={code}>{code}</li>)
          )}
        </ul>
        {packingLink}
        {boardLink}
        <div className="id-row">
          <button type="button" className="secondary" onClick={() => open({ kind: 'changePin' })}>
            {t('修改 PIN', 'Change PIN')}
          </button>
          <button type="button" className="secondary" onClick={state.logout}>
            {t('退出全部会话', 'Sign out everywhere')}
          </button>
        </div>
      </section>
    )
  const nameOf = (id: string) => view.devices?.find((d) => d.id === id)?.name ?? id
  return (
    <section className="id-dashboard">
      {(!embedded || tab === 'team') && (
        <>
          {' '}
          <div className="id-row">
            <h1>{t('我的账号', 'My account')}</h1>
            <span className="badge">{nameOf(session.deviceId)}</span>
            {boardLink}
            {packingLink}
            {!embedded && store && manager && (
              <button className="secondary" onClick={() => setTab('jobs')}>
                {t('打印任务', 'Print jobs')}
              </button>
            )}
            <button
              type="button"
              className="secondary id-end"
              onClick={() => open({ kind: 'changePin' })}
            >
              {t('修改 PIN', 'Change PIN')}
            </button>
            <button type="button" className="secondary" onClick={state.logout}>
              {t('退出全部会话', 'Sign out everywhere')}
            </button>
          </div>
        </>
      )}
      {manager && (
        <>
          <div className="id-row id-tabs">
            {!embedded && (
              <>
                <button type="button" aria-pressed={tab === 'team'} onClick={() => setTab('team')}>
                  <Users size={18} />
                  {t('员工管理', 'Staff')}
                </button>
                <button type="button" aria-pressed={tab === 'devices'} onClick={() => setTab('devices')}>
                  <Monitor size={18} />
                  {t('设备管理', 'Devices')}
                </button>
                <button type="button" aria-pressed={tab === 'audit'} onClick={() => setTab('audit')}>
                  <History size={18} />
                  {t('操作记录', 'Activity')}
                </button>
                {store && (
                  <button
                    type="button"
                    aria-pressed={tab === 'kitchen'}
                    onClick={() => setTab('kitchen')}
                  >
                    {t('厨房配置', 'Kitchen setup')}
                  </button>
                )}
              </>
            )}
            {tab === 'team' && (
              <>
                {owner && (
                  <button className="secondary id-end" onClick={() => open({ kind: 'resize' })}>
                    {t('切换 PIN 长度', 'Change PIN length')}
                  </button>
                )}
                <button className="primary" onClick={() => open({ kind: 'create' })}>
                  {t('新增员工', 'Add employee')}
                </button>
              </>
            )}
            {tab === 'devices' && view.pendingPair && cancelPair}
            {tab === 'devices' && (
              <button className="primary id-end" onClick={() => open({ kind: 'issuePair' })}>
                {t('生成配对码', 'Issue pairing code')}
              </button>
            )}
          </div>
          {tab === 'kitchen' && store && state.bearer && (
            <KitchenConfigEditor token={state.bearer} t={t} />
          )}
          {tab === 'team' && store && state.bearer && (
            <LegacyKitchen token={state.bearer} english={language === 'en'} />
          )}
          {tab === 'team' &&
            employees.map((person) => {
              const editable = person.role !== 'owner' && (owner || person.role !== 'manager')
              return (
                <article key={person.id} className="id-row">
                  <div>
                    <strong>{person.name}</strong> · {roleName(person.role, t)}
                    <br />
                    <small>{person.id}</small>
                    {person.role === 'kitchen' && (
                      <p className="id-pin-rules">
                        {t('授权档口', 'Authorized stations')} · {person.stations?.join(' / ')}
                      </p>
                    )}
                  </div>
                  <span className="badge">
                    {!person.active
                      ? t('已停用', 'Disabled')
                      : person.temporary
                        ? t('待改密', 'Change required')
                        : person.deviceId
                          ? nameOf(person.deviceId)
                          : t('可登录', 'Active')}
                  </span>
                  {editable && (
                    <div className="id-row id-end">
                      {person.active && (
                        <button onClick={() => open({ kind: 'update', person })}>
                          {t('编辑', 'Edit')}
                        </button>
                      )}
                      <button onClick={() => open({ kind: 'reset', person })}>
                        {person.active ? t('重置 PIN', 'Reset PIN') : t('恢复员工', 'Reactivate')}
                      </button>
                      {person.active && (
                        <button onClick={() => open({ kind: 'disable', person })}>
                          {t('停用', 'Disable')}
                        </button>
                      )}
                      {person.deviceId && (
                        <button onClick={() => open({ kind: 'forceLogout', person })}>
                          {t('强制退出', 'Sign out')}
                        </button>
                      )}
                    </div>
                  )}
                </article>
              )
            })}
          {tab === 'devices' &&
            view.devices?.map((d) => (
              <article key={d.id} className="id-row">
                <div>
                  <strong>{d.name}</strong>
                  <br />
                  <small>
                    {d.station === 'main'
                      ? t('主收银机', 'Main POS station')
                      : t('副收银机', 'Secondary POS station')}{' '}
                    · {homes(t)[d.policy.home]} · {d.idleSeconds} s
                  </small>
                  <br />
                  <small>
                    {t('最近在线', 'Last seen')} · {deviceTime(d.lastSeen)}
                    <br />
                    {t('最近活跃', 'Last active')} · {deviceTime(d.lastActive)}
                    {d.status !== 'revoked' && (
                      <>
                        <br />
                        {t('配对有效期至', 'Paired until')} · {deviceTime(d.pairingExpiresAt)}
                      </>
                    )}
                  </small>
                </div>
                {d.id === session.deviceId && <span className="badge">{t('本机', 'This device')}</span>}
                {d.status !== 'paired' ? (
                  <span className="badge neutral">
                    {d.status === 'revoked'
                      ? t('已撤销', 'Revoked')
                      : t('已过期，请重新配对', 'Expired. Pair again.')}
                  </span>
                ) : (
                  <div className="id-row id-end">
                    <button onClick={() => select({ device: d, revoke: false })}>
                      {t('设备设置', 'Device settings')}
                    </button>
                    {d.id !== session.deviceId && (
                      <button onClick={() => select({ device: d, revoke: true })}>
                        {t('撤销设备', 'Revoke device')}
                      </button>
                    )}
                  </div>
                )}
                {d.status === 'paired' && d.blockedUntil > Date.now() && d.id !== session.deviceId && (
                  <button
                    className="secondary id-end"
                    onClick={() => open({ kind: 'unblock', deviceId: d.id, name: d.name })}
                  >
                    {t('解除限制', 'Unblock device')}
                  </button>
                )}
              </article>
            ))}
          {tab === 'audit' &&
            view.audit?.map((entry, i) => (
              <article className="id-row" key={i}>
                <time>
                  {new Date(entry.at).toLocaleString(
                    { en: 'en-US', tw: 'zh-TW', zh: 'zh-CN' }[language],
                  )}
                </time>
                <strong>{entry.action}</strong>
                <span>
                  {entry.actor} → {entry.target}
                </span>
                <span>
                  {nameOf(entry.device)} · {entry.detail}
                </span>
                <span className="badge">
                  {entry.success ? t('成功', 'Success') : t('拒绝', 'Denied')}
                </span>
              </article>
            ))}
        </>
      )}
    </section>
  )
}
