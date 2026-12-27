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
  canRestock,
  disabled,
  back,
  submit,
  children,
}: {
  mode: ApprovalMode
  action: '改配' | '退菜' | '关桌'
  required: boolean
  canRestock?: boolean
  disabled: boolean
  back: () => void
  submit: (value: Authorization) => Promise<void>
  children: ReactNode
}) {
  const [reason, setReason] = useState('')
  const [approved, setApproved] = useState(false)
  const [restore, setRestore] = useState(false)
  const [stockReason, setStockReason] = useState('')
  const [stockApproved, setStockApproved] = useState(false)
  const ready =
    reason.trim() &&
    (!required || approved) &&
    (!restore || (canRestock && stockApproved && stockReason.trim()))
  return (
    <>
      <div className="review mt-3">
        <div className="row mb-2">
          <b>{action}确认</b>
          <span className="badge">
            {modeLabels[mode]}模式 · {required ? '需经理批准' : '员工可办理'}
          </span>
        </div>
        {children}
      </div>
      <fieldset disabled={disabled} className="approval">
        <label>
          操作原因
          <input
            type="text"
            aria-label="操作原因"
            maxLength={160}
            value={reason}
            placeholder="必填，记录在业务审计中"
            onChange={(e) => {
              setReason(e.target.value)
              setApproved(false)
            }}
          />
        </label>
        {required && (
          <label>
            <input
              type="checkbox"
              checked={approved}
              disabled={!reason.trim()}
              onChange={(e) => setApproved(e.target.checked)}
            />
            演示经理批准
          </label>
        )}
        {action === '退菜' && (
          <div className="stock-decision">
            <small>
              默认不返还。{canRestock ? '厨房待处理不代表尚未制作。' : '原份没有扣减记录，不能返还。'}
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
                已确认未制作，申请返还 1 份
              </label>
            )}
            {restore && (
              <>
                <label>
                  返还原因
                  <input
                    type="text"
                    maxLength={160}
                    value={stockReason}
                    placeholder="请注明向厨房核实的结果"
                    onChange={(e) => {
                      setStockReason(e.target.value)
                      setStockApproved(false)
                    }}
                  />
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={stockApproved}
                    disabled={!stockReason.trim()}
                    onChange={(e) => setStockApproved(e.target.checked)}
                  />
                  演示经理批准返还
                </label>
              </>
            )}
          </div>
        )}
      </fieldset>
      <div className="row">
        <button className="secondary" disabled={disabled} onClick={back}>
          {action === '关桌' ? '返回点菜' : '返回编辑'}
        </button>
        <button
          className={action === '改配' ? 'primary' : 'danger'}
          disabled={disabled || !ready}
          onClick={() =>
            void submit({
              reason: reason.trim(),
              ...(required ? { approvedBy: demoManager } : {}),
              ...(restore
                ? { restock: { unprepared: true, approvedBy: demoManager, reason: stockReason.trim() } }
                : {}),
            })
          }
        >
          确认{action}
        </button>
      </div>
    </>
  )
}
