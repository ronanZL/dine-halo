import { isIPv4 } from 'node:net'
import type { KitchenConfig, KitchenPreview } from '@dinehalo/contracts'
import { demoMenu, type Menu, type Offer, type PriceSnapshot } from '@dinehalo/pricing'
import { requireRule } from '../../platform/errors.ts'
import type { Tx } from '../../platform/schema.ts'
import { routeKitchenBatch, type KitchenRouteItem } from './routing.ts'

export type KitchenComponent = KitchenRouteItem & {
  zh: string
  en: string
  spec: string
  note: string
  options: string[]
  modifiers: string[]
}

const services = ['table', 'toGo', 'eatIn', 'pickup'] as const
const defaults = demoMenu().products
const byCode = new Map(defaults.map((p) => [p.code, p]))

function initial(): KitchenConfig {
  return {
    stations: [{ id: '热档', mode: 'display', printers: [], warningMinutes: 10, overdueMinutes: 15 }],
    printers: [],
    autoReceipt: true,
    requirePackCheck: true,
    rules: defaults.map((p) => ({ id: p.id, productId: p.id, station: '热档' })),
  }
}

function normalize(config: KitchenConfig): KitchenConfig {
  return { ...config, requirePackCheck: config.requirePackCheck !== false }
}

export async function readConfig(tx: Tx): Promise<{ version: number; config: KitchenConfig }> {
  const row = await tx.selectFrom('kitchen_config').selectAll().where('id', '=', 1).executeTakeFirst()
  return row
    ? { version: row.version, config: normalize(JSON.parse(row.body) as KitchenConfig) }
    : { version: 0, config: initial() }
}

// Pre-M3 offers have only a code. Never bind a new product to a demo rule by its reused code.
function product(code: string, id?: string, categories?: string[]) {
  const fallback = id ? undefined : byCode.get(code)
  return { productId: id ?? fallback?.id ?? code, categories: categories ?? fallback?.categories ?? [] }
}

const main = /^main\d+$/
function independent(id: string) {
  return id === 'rice' || id === 'soup' || main.test(id)
}

export function components(
  snapshot: PriceSnapshot,
  offer: Offer | null,
  portionId: string,
): KitchenComponent[] {
  const { choices } = snapshot
  const common = {
    ...product(snapshot.code, snapshot.productId ?? offer?.productId, offer?.categories),
    portionId,
    spec: snapshot.spec ?? offer?.spec ?? '',
    note: snapshot.note ?? '',
  }
  const extra = choices.filter(
    (c) =>
      !independent(c.group) && !c.group.startsWith('method') && (!/^g\d+s\d+$/.test(c.group) || c.ref),
  )
  const units = choices.filter((c) => independent(c.group))
  const output: KitchenComponent[] = []
  function add(componentId: string, choice?: PriceSnapshot['choices'][number]) {
    const attached =
      componentId === 'main'
        ? extra
        : main.test(componentId)
          ? [...extra, ...choices.filter((c) => c.group === 'method' + componentId.slice(4))]
          : []
    output.push({
      ...common,
      componentId,
      zh: choice?.zh ?? snapshot.zh,
      en: choice?.en ?? snapshot.en,
      options: [...(choice ? [choice.id] : []), ...attached.map((c) => c.ref ?? c.id)],
      modifiers: attached.map((c) => (c.zh === c.en ? c.zh : c.zh + ' / ' + c.en)),
    })
  }
  if (!units.some((c) => main.test(c.group))) add('main')
  for (const unit of units) add(unit.group, unit)
  return output
}

async function previewItems(tx: Tx) {
  const row = await tx
    .selectFrom('menu_versions')
    .select('body')
    .orderBy('revision', 'desc')
    .executeTakeFirst()
  if (row) {
    const menu = JSON.parse(row.body) as Menu
    return menu.products
      .filter((p) => !p.archived && !p.storeOff)
      .map((p) => ({
        ...product(p.code, p.id, p.categories),
        code: p.code,
        ids:
          p.template === 'pair'
            ? ['main1', 'main2']
            : p.template === 'lunch'
              ? ['main', 'soup', 'rice']
              : ['main'],
      }))
  }
  return (await tx.selectFrom('menu').select('offer').orderBy('code').execute()).map((raw) => {
    const offer = JSON.parse(raw.offer) as Offer
    const ids = offer.groups.map((g) => g.id).filter(independent)
    return {
      ...product(offer.code, offer.productId, offer.categories),
      code: offer.code,
      ids: ids.some((id) => main.test(id)) ? ids : ['main', ...ids],
    }
  })
}

export function printerTarget({ kind, address }: KitchenConfig['printers'][number]) {
  if (!address || address.trim() !== address) return
  if (kind === 'windows')
    return /[\\/:]/.test(address) || Array.from(address).some((c) => c.charCodeAt(0) < 32)
      ? undefined
      : address
  const ip = address.replace(/:9100$/, '')
  if (!isIPv4(ip)) return
  if (ip === '127.0.0.1' || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)) return ip
}

function invalid(config: KitchenConfig) {
  const { stations, printers, rules, receiptPrinter } = config
  const printerIds = new Set(printers.map((p) => p.id))
  const stationIds = new Set(stations.map((s) => s.id))
  const targets = printers.map((p) => {
    const target = printerTarget(p)
    return target ? p.kind + ':' + target.toLowerCase() : undefined
  })
  return (
    !stations.length ||
    printerIds.size !== printers.length ||
    stationIds.size !== stations.length ||
    new Set(rules.map((r) => r.id)).size !== rules.length ||
    targets.includes(undefined) ||
    new Set(targets).size !== printers.length ||
    !!(receiptPrinter && !printerIds.has(receiptPrinter)) ||
    stations.some(
      (s) =>
        s.warningMinutes >= s.overdueMinutes ||
        (s.mode !== 'display' && !s.printers.length) ||
        s.printers.some((id) => !printerIds.has(id)),
    ) ||
    rules.some((r) => !stationIds.has(r.station))
  )
}

export async function previewConfig(tx: Tx, config: KitchenConfig): Promise<KitchenPreview[]> {
  const stations = new Map(config.stations.map((s) => [s.id, s]))
  const result: KitchenPreview[] = []
  const invalidSetup = invalid(config)
  for (const { productId, code, categories, ids } of await previewItems(tx)) {
    for (const componentId of ids)
      for (const service of services) {
        const item = { portionId: 'preview', productId, categories, componentId, modifiers: [] }
        const match = routeKitchenBatch(service, [item], config.rules, stations)
        const base = { code, productId, componentId, service }
        if (!match.ok) {
          const issue = match.issues[0]!
          result.push({
            ...base,
            station: '',
            printers: [],
            ruleIds: issue.ruleIds,
            issue: issue.reason,
          })
        } else {
          const { station, printers, ruleIds } = match.routes[0]!
          result.push({
            ...base,
            station,
            printers,
            ruleIds,
            ...(invalidSetup ? { issue: 'invalid' } : {}),
          })
        }
      }
  }
  return result
}

export async function publishConfig(tx: Tx, config: KitchenConfig, version: number): Promise<void> {
  const previous = await readConfig(tx)
  requireRule(previous.version === version, 'VERSION_CONFLICT')
  requireRule(
    !invalid(config) && !(await previewConfig(tx, config)).some((row) => row.issue),
    'KITCHEN_ROUTE',
  )
  const next = { version: version + 1, body: JSON.stringify(config) }
  await tx
    .insertInto('kitchen_config')
    .values({ id: 1, ...next })
    .onConflict((oc) => oc.column('id').doUpdateSet(next))
    .execute()
}
