import { useStation } from './identity/Station.tsx'
import { t as translate } from './translate.ts'
import { useState, type ReactNode } from 'react'
import { demoManager, type ApprovalMode, type Command } from '@dinehalo/contracts'

export type Authorization = Pick<
  Extract<Command, { kind: 'cancelPortion' }>,
  'reason' | 'approvedBy' | 'restock'
>
export const modeLabels: Record<ApprovalMode, string> = {
  relaxed: '宽松',
  tiered: '分级',
  strict: '严格',
}
export function Approval({
  mode,
  action,
  required,
  units = 1,
  family = false,
  canRestock,
  disabled,
  reviewed = true,
  back,
  submit,
  children,
}: {
  mode: ApprovalMode
  action: '改配' | '退菜' | '关桌' | '撤单'
  required: boolean
  units?: number
  family?: boolean
  canRestock?: boolean
  disabled: boolean
  reviewed?: boolean
  back: () => void
  submit: (value: Authorization) => Promise<void>
  children: ReactNode
}) {
  const station = useStation()
  const [reason, setReason] = useState('')
  const [approved, setApproved] = useState(false)
  const [restore, setRestore] = useState(false)
  const [stockReason, setStockReason] = useState('')
  const [stockApproved, setStockApproved] = useState(false)
  const ready =
    reason.trim() &&
    (!required || station || approved) &&
    (!restore || (canRestock && (station || stockApproved) && stockReason.trim()))
  return (
    <>
      <div className="review mt-3">
        <div className="row mb-2">
          <b>
            {translate(action)}
            {translate('确认')}
          </b>
          <span className="badge">
            {translate(modeLabels[mode])}
            {translate('模式 ·')} {translate(required ? '需经理批准' : '员工可办理')}
          </span>
        </div>
        {children}
      </div>
      <fieldset disabled={disabled} className="approval">
        <label>
          {translate('操作原因')}
          <input
            type="text"
            aria-label={translate('操作原因')}
            maxLength={160}
            value={reason}
            placeholder={translate('必填，记录在业务审计中')}
            onChange={(e) => {
              setReason(e.target.value)
              setApproved(false)
            }}
          />
        </label>
        {required && !station && (
          <label>
            <input
              type="checkbox"
              checked={approved}
              disabled={!reason.trim()}
              onChange={(e) => setApproved(e.target.checked)}
            />
            {translate('演示经理批准')}
          </label>
        )}
        {action === '退菜' && (
          <div className="stock-decision">
            <small>
              {translate('默认不返还。')}
              {translate(canRestock ? '厨房待处理不代表尚未制作。' : '原份没有扣减记录，不能返还。')}
            </small>
            {canRestock && (
              <label>
                <input
                  type="checkbox"
                  checked={restore}
                  onChange={(e) => {
                    setRestore(e.target.checked)
                    setStockApproved(false)
                  }}
                />
                {translate(
                  family ? '确认均未制作，返还整套原扣减' : '已确认未制作，申请返还 ' + units + ' 份',
                )}
              </label>
            )}
            {restore && (
              <>
                <label>
                  {translate('返还原因')}
                  <input
                    type="text"
                    maxLength={160}
                    value={stockReason}
                    placeholder={translate('请注明向厨房核实的结果')}
                    onChange={(e) => {
                      setStockReason(e.target.value)
                      setStockApproved(false)
                    }}
                  />
                </label>
                {!station && (
                  <label>
                    <input
                      type="checkbox"
                      checked={stockApproved}
                      disabled={!stockReason.trim()}
                      onChange={(e) => setStockApproved(e.target.checked)}
                    />
                    {translate('演示经理批准返还')}
                  </label>
                )}
              </>
            )}
          </div>
        )}
      </fieldset>
      <div className="row">
        <button className="secondary" disabled={disabled} onClick={back}>
          {translate(action === '关桌' || action === '撤单' ? '返回点菜' : '返回编辑')}
        </button>
        <button
          className={action === '改配' ? 'primary' : 'danger'}
          disabled={disabled || !ready || !reviewed}
          onClick={() =>
            void submit({
              reason: reason.trim(),
              ...(required && !station ? { approvedBy: demoManager } : {}),
              ...(restore
                ? {
                    restock: {
                      unprepared: true,
                      ...(station ? {} : { approvedBy: demoManager as typeof demoManager }),
                      reason: stockReason.trim(),
                    },
                  }
                : {}),
            })
          }
        >
          {translate('确认')}
          {translate(action)}
        </button>
      </div>
    </>
  )
}
