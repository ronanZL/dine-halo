import { compile, demoMenu, price, validateMenu, type Menu, type Offer } from '@dinehalo/pricing'
export class StudioError extends Error {
  details: { line?: number; code?: string; latest?: number; issues?: string[] }
  constructor(message: string, details: StudioError['details']) {
    super(message)
    this.details = details
  }
}
export function check(value: unknown, message = 'INVALID'): asserts value {
  if (!value) throw new Error(message)
}
export function validate(menu: Menu) {
  const issues = validateMenu(menu)
  menu.products.forEach((p, i) => {
    if (!p.station?.trim()) issues.push('第 ' + (i + 1) + ' 行 · 缺少档口')
    if (!p.en.trim() || !p.zh.trim()) issues.push('第 ' + (i + 1) + ' 行 · 缺少翻译')
  })
  return issues
}
export function draft(source: string, format: string) {
  const menu = demoMenu()
  const lines = source.trim().split(/\r?\n/)
  if (format === 'json') Object.assign(menu, JSON.parse(source))
  else {
    check(['csv', 'text', 'mock'].includes(format))
    menu.products = lines.map((line, i) => {
      const [code = '', zh = '', en = '', base = '', station = '', fried] = line
        .split(format === 'csv' ? ',' : '|')
        .map((x) => x.trim())
      if (!line.includes(format === 'csv' ? ',' : '|'))
        throw new StudioError('IMPORT_FORMAT', { line: i + 1 })
      const product = menu.products.find((p) => p.code === code) ?? {
        ...menu.products.find((p) => p.template === 'single')!,
        id: 'import-' + i,
        pool: code,
      }
      return {
        ...product,
        code,
        zh,
        en,
        base: Number(base),
        station,
        ...(fried ? { fried: Number(fried) } : {}),
      }
    })
  }
  return {
    menu,
    issues: validate(menu),
    source: format,
    review: menu.products.map((p, i) => ({
      line: i + 1,
      code: p.code,
      confidence: format === 'mock' || !p.en ? 'low' : 'manual',
    })),
  }
}
export type Line = { code: string; choices: string[] }
export function calculate(offers: Offer[], line: Line) {
  const item = offers.find((o) => o.code === line.code)
  check(item && !item.blocked, 'UNAVAILABLE')
  check(
    Array.isArray(line.choices) &&
      !item.groups.some((g) => g.options.some((o) => o.blocked && line.choices.includes(o.id))),
    'OPTION',
  )
  return price(item, line.choices, item.tax ?? 0)
}
type Sample = Line & { expected?: string[]; total?: number; at?: string }
export function trial(menu: Menu, samples: Sample[]) {
  check(Array.isArray(samples), 'INVALID_SAMPLES')
  return samples.map((s, i) => {
    if (!s || typeof s.code !== 'string' || !Array.isArray(s.choices))
      throw new StudioError('INVALID_SAMPLES', { line: i + 1 })
    const at = s.at ?? '2026-12-30T17:00:00Z'
    const quote = (channel: 'store' | 'web') => {
      try {
        return calculate(compile(menu, at, channel, []), s)
      } catch (e) {
        throw new StudioError(
          e instanceof Error && e.message === 'UNAVAILABLE' ? 'UNAVAILABLE' : 'OPTION',
          { line: i + 1, code: s.code.slice(0, 80) },
        )
      }
    }
    const item = quote('store')
    const web = quote('web')
    const choices = item.choices.map((c) => c.id)
    return {
      line: i + 1,
      code: s.code,
      choices,
      extras: item.choices.map((c) => [c.id, c.extra]),
      amount: item.total,
      web: web.total,
      content: s.expected
        ? JSON.stringify(choices) === JSON.stringify(s.expected)
          ? 'match'
          : 'different'
        : 'unknown',
      amountCheck: s.total === undefined ? 'unknown' : s.total === item.total ? 'match' : 'different',
      delta: s.total === undefined ? null : item.total - s.total,
    }
  })
}
