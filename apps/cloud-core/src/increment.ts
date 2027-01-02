import { isDeepStrictEqual } from 'node:util'
import { validMenuShape } from '@dinehalo/contracts'
import { demoMenu, type Menu, type Product } from '@dinehalo/pricing'
import { check, StudioError } from './menu.ts'

type Patch = Partial<Omit<Menu, 'products'>> & { products: Partial<Product>[] }
export function changeset(source: string, format: string): Patch {
  if (format === 'json') {
    const input = JSON.parse(source)
    return Array.isArray(input) ? { products: input } : input
  }
  check(['csv', 'text', 'mock'].includes(format))
  const separator = format === 'csv' ? ',' : '|'
  return {
    products: source
      .trim()
      .split(/\r?\n/)
      .map((line, i) => {
        const fields = line.split(separator).map((s) => s.trim())
        const [code, zh, en, base, station, fried, action] = fields
        if (
          !code ||
          fields.length < 2 ||
          fields.length > 7 ||
          (action && !['下架', '恢复', 'archive', 'restore'].includes(action))
        )
          throw new StudioError('IMPORT_FORMAT', { line: i + 1 })
        return {
          code,
          ...(zh ? { zh } : {}),
          ...(en ? { en } : {}),
          ...(base ? { base: Number(base) } : {}),
          ...(station ? { station } : {}),
          ...(fried ? { fried: Number(fried) } : {}),
          ...(action ? { archived: action === '下架' || action === 'archive' } : {}),
        }
      }),
  }
}

export function compose(before: Menu | undefined, patch: Patch, mode: 'merge' | 'replace'): Menu {
  check(mode === 'merge' || mode === 'replace', 'INVALID_MENU')
  check(Array.isArray(patch?.products) && patch.products.length <= 100, 'INVALID_MENU')
  const defaults = demoMenu()
  const previous = before?.products ?? []
  const products = mode === 'merge' ? [...previous] : []
  const seen = new Set<string>()
  for (const [index, row] of patch.products.entries()) {
    check(row && typeof row === 'object' && !Array.isArray(row), 'INVALID_MENU')
    const old = previous.find((p) => (row.id !== undefined ? p.id === row.id : p.code === row.code))
    const code = row.code ?? old?.code
    if (
      !code ||
      typeof code !== 'string' ||
      seen.has(code.toUpperCase()) ||
      (old && old.code !== code) ||
      (!old && previous.some((p) => p.code.toUpperCase() === code.toUpperCase() || p.id === row.id))
    )
      throw new StudioError('ITEM_CONFLICT', { line: index + 1 })
    seen.add(code.toUpperCase())
    if (!old && row.archived === true && mode === 'merge' && before)
      throw new StudioError('ITEM_CONFLICT', { line: index + 1 })
    // The empty demo studio supports the original lunch and pair templates.
    if (!old || mode === 'replace') check(row.zh && row.en && row.base && row.station, 'INVALID_MENU')
    const seed = (!before && defaults.products.find((p) => p.code === code)) || {
      id: code,
      pool: code,
      spec: '标准份',
      categories: ['常用'],
      tax: 0,
      template: 'single',
      lunchOnly: false,
    }
    const product = {
      ...(old && mode === 'merge' ? old : seed),
      ...row,
      code,
      id: old?.id ?? row.id ?? seed.id,
    }
    if (old && mode === 'merge') products[previous.indexOf(old)] = product as Product
    else products.push(product as Product)
  }
  const menu = { ...(before ?? defaults), ...patch, products }
  check(validMenuShape(menu), 'INVALID_MENU')
  return menu
}

export function differences(before: Menu | undefined, after: Menu) {
  const old = before?.products ?? []
  const codes = new Set([...old, ...after.products].map((p) => p.code))
  return Array.from(codes).flatMap((code) => {
    const a = old.find((p) => p.code === code),
      b = after.products.find((p) => p.code === code)
    if (isDeepStrictEqual(a, b)) return []
    const kind = !b
      ? 'remove'
      : b.archived && !a?.archived
        ? 'archive'
        : !a
          ? 'add'
          : a.archived && !b.archived
            ? 'restore'
            : 'edit'
    const fields = Object.keys({ ...a, ...b }).filter(
      (k) => !isDeepStrictEqual(a?.[k as keyof Product], b?.[k as keyof Product]),
    )
    return [{ code, kind, fields }]
  })
}
