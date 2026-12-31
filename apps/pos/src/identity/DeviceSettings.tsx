import { useState } from 'react'
import { defaultDevicePolicy, type DevicePolicy } from '@dinehalo/contracts'
import type { Snapshot, Action } from './useIdentity.ts'
import type { Labels } from './AccountForm.tsx'

type Device = NonNullable<Snapshot['devices']>[number]
export type DeviceEdit = { device: Device; revoke: boolean }

export function homes(t: Labels) {
  return {
    front: t('前台', 'Front desk'),
    floor: t('堂食', 'Dining room'),
    quick: t('快单', 'Quick orders'),
    pickup: t('取餐台', 'Pickup'),
  }
}
export function DeviceSettings({
  edit,
  t,
  pending,
  run,
  cancel,
}: {
  edit: DeviceEdit
  t: Labels
  pending: boolean
  run: (action: Action) => Promise<void>
  cancel: () => void
}) {
  const { device, revoke } = edit
  const [policy, set] = useState(device.policy)
  const [seconds, idle] = useState(device.idleSeconds)
  const events: Record<string, string> = {
    send: t('送厨', 'Send'),
    firePortion: t('立即叫起', 'Fire now'),
    saveExit: t('保存并退出', 'Save and exit'),
    moveTable: t('转桌', 'Move table'),
    mergeTables: t('合桌', 'Merge tables'),
    cash: t('确认找零', 'Confirm change'),
    pickup: t('取餐交付', 'Hand off order'),
  }
  return (
    <form
      className="id-card"
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault()
        const data = new FormData(e.currentTarget)
        const admin = {
          deviceId: device.id,
          adminPin: String(data.get('pin')),
          reason: String(data.get('reason')),
        }
        const input = e.currentTarget.elements.namedItem('pin') as HTMLInputElement
        input.value = ''
        void run(
          revoke
            ? { action: 'revokeDevice', ...admin }
            : {
                action: 'setDevice',
                name: String(data.get('name')),
                seconds: seconds as ReturnType<typeof defaultDevicePolicy>['idleSeconds'],
                policy,
                ...admin,
              },
        )
      }}
    >
      <h2>
        {revoke ? t('撤销设备', 'Revoke device') : t('设备设置', 'Device settings')} · {device.name}
      </h2>
      <fieldset disabled={pending}>
        {revoke ? (
          <p>
            {t(
              '本机会话将失效，重新使用须再次配对。',
              'The selected device will be signed out and must pair again.',
            )}
          </p>
        ) : (
          <>
            <label>
              {t('设备名称', 'Device name')}
              <input required maxLength={48} name="name" defaultValue={device.name} />
            </label>
            <div className="id-columns">
              <label>
                {t('默认首页', 'Home screen')}
                <select
                  value={policy.home}
                  onChange={(e) => set({ ...policy, home: e.target.value as DevicePolicy['home'] })}
                >
                  {Object.entries(homes(t)).map(([k, v]) => (
                    <option value={k} key={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {t('空闲锁屏', 'Idle timeout')}
                <select value={seconds} onChange={(e) => idle(Number(e.target.value))}>
                  {[30, 60, 120, 300, 600, 900].map((s) => (
                    <option key={s} value={s}>
                      {s === 30 ? t('30 秒', '30 sec') : s / 60 + t(' 分钟', ' min')}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {t('锁屏模式', 'Lock mode')}
                <select
                  value={policy.mode}
                  onChange={(e) => set({ ...policy, mode: e.target.value as DevicePolicy['mode'] })}
                >
                  <option value="idle">{t('仅空闲自动锁屏', 'Idle only')}</option>
                  <option value="complete">{t('操作完成后锁屏', 'On completion and idle')}</option>
                </select>
              </label>
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  const d = defaultDevicePolicy(policy.home)
                  idle(d.idleSeconds)
                  set(d.policy)
                }}
              >
                {t('恢复默认', 'Restore defaults')}
              </button>
            </div>
            {policy.mode === 'complete' && (
              <div className="id-columns">
                {Object.entries(events).map(([key, label]) => (
                  <label className="id-row" key={key}>
                    <input
                      type="checkbox"
                      checked={policy.events.includes(key)}
                      onChange={(e) =>
                        set({
                          ...policy,
                          events: e.target.checked
                            ? [...policy.events, key]
                            : policy.events.filter((x) => x !== key),
                        })
                      }
                    />
                    {label}
                  </label>
                ))}
                <label className="id-row">
                  <input
                    type="checkbox"
                    checked={policy.allowContinue}
                    onChange={(e) => set({ ...policy, allowContinue: e.target.checked })}
                  />
                  {t('允许送厨并继续', 'Allow send and continue')}
                </label>
              </div>
            )}
          </>
        )}
        <label>
          {t('原因', 'Reason')}
          <input name="reason" required maxLength={160} />
        </label>
        <label>
          {t('管理人员 PIN', 'Manager PIN')}
          <input
            type="password"
            name="pin"
            inputMode="numeric"
            autoComplete="new-password"
            maxLength={6}
            required
          />
        </label>
        <div className="id-row">
          <button type="button" className="secondary" onClick={cancel}>
            {t('取消', 'Cancel')}
          </button>
          <button className="primary" type="submit" data-save={revoke ? undefined : true}>
            {revoke ? t('确认撤销', 'Confirm revocation') : t('保存设备设置', 'Save device settings')}
          </button>
        </div>
      </fieldset>
    </form>
  )
}
