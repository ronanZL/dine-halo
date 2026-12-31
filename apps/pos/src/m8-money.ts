export function parseUSD(value: string, negative = false) {
  const s = value.trim()
  if (!/^-?(?:\d{1,7}(?:\.\d{0,2})?|\.\d{1,2})$/.test(s) || (!negative && s.startsWith('-')))
    return undefined
  const [whole, frac = ''] = s.replace('-', '').split('.')
  return (Number(whole) * 100 + Number(frac.padEnd(2, '0'))) * (s.startsWith('-') ? -1 : 1)
}
export function keyAmount(value: string, key: string) {
  if (key === '清空') return ''
  if (key === '⌫') return value.slice(0, -1)
  if (key === '±') return value.startsWith('-') ? value.slice(1) : '-' + value
  const next =
    (key === '.' && (!value || value === '-')
      ? value + '0'
      : key === '.'
        ? value
        : value.replace(/^(-?)0$/, '$1')) + key
  return /^-?\d{0,7}(\.\d{0,2})?$/.test(next) ? next : value
}
export const approvalNeeded = (action: string, amount: number) =>
  ['reverse', 'transfer'].includes(action) ||
  (['expense', 'packaging'].includes(action) && amount > 5000)
