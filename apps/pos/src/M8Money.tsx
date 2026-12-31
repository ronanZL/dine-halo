import { t as translate } from './translate.ts'
import { useState } from 'react'
import { keyAmount, parseUSD } from './m8-money.ts'
import { Keyboard } from 'lucide-react'
export function M8Money({
  label,
  value,
  onChange,
  disabled = false,
  allowNegative = false,
}: {
  label: string
  value: string
  onChange: (v: string) => void
  disabled?: boolean
  allowNegative?: boolean
}) {
  const [visible, toggle] = useState(false)
  const invalid = !!value && parseUSD(value, allowNegative) === undefined
  return (
    <div className="m8-money">
      <label>
        {translate(label)}
        <span>
          <b>$</b>
          <input
            aria-label={translate(label)}
            aria-invalid={invalid}
            disabled={disabled}
            placeholder="0.00"
            inputMode="decimal"
            autoComplete="off"
            value={value}
            onChange={(e) => onChange(e.target.value)}
          />
          <button
            type="button"
            aria-label={translate(label) + translate('数字键盘')}
            aria-expanded={visible}
            onClick={() => toggle(!visible)}
            disabled={disabled}
          >
            <Keyboard size={22} />
          </button>
        </span>
      </label>
      {invalid && <small className="warning">{translate('请输入美元金额，最多两位小数')}</small>}
      {visible && (
        <div className="m8-pad">
          {[
            '1',
            '2',
            '3',
            '4',
            '5',
            '6',
            '7',
            '8',
            '9',
            '.',
            '0',
            '⌫',
            '清空',
            ...(allowNegative ? ['±'] : []),
            '完成',
          ].map((k) => (
            <button
              key={k}
              type="button"
              disabled={disabled}
              onClick={() => (k === '完成' ? toggle(false) : onChange(keyAmount(value, k)))}
            >
              {translate(k)}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
