import { preferences } from './preferences.ts'
import { english, traditional } from './translations.ts'
// Translate display strings only. Keep command values and saved business data unchanged.
export function t<T>(value: T): T {
  const lang = preferences().language
  if (typeof value !== 'string' || lang === 'zh' || value === '简体中文' || value === '繁體中文')
    return value
  if (lang === 'tw') return value.replace(/[\u4e00-\u9fff]/g, (ch) => traditional[ch] ?? ch) as T
  return value
    .replace(/(\d+) 号座/g, 'Seat $1')
    .replace(/已确认(?= ·|$)/, ' · Confirmed')
    .replace('必选 1 项', 'Choose one')
    .replace('外带 To Go', 'To Go')
    .replace('店内 Eat In', 'Eat In')
    .replace('自取 Pick Up', 'Pick Up')
    .replace(/[\u4e00-\u9fff]+/g, (w) => english[w] ?? w)
    .replaceAll('，', ', ')
    .replaceAll('。', '. ')
    .replaceAll('：', ': ')
    .replaceAll('（', ' (')
    .replaceAll('）', ')')
    .trimEnd() as T
}
