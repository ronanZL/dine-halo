import { mkdirSync, mkdtempSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { KitchenConfig } from '@dinehalo/contracts'
import { compile, demoMenu, price, type Offer } from '@dinehalo/pricing'
import { initialize } from '../src/platform/database.ts'
import type { DB } from '../src/platform/schema.ts'
import { components, previewConfig, publishConfig, readConfig } from '../src/modules/kitchen/config.ts'

let db: DB
beforeEach(async () => {
  const root = fileURLToPath(new URL('../../../.local/test/', import.meta.url))
  mkdirSync(root, { recursive: true })
  db = await initialize(mkdtempSync(root + 'm62-config-') + '/fixture.sqlite')
})
afterEach(async () => {
  await db.destroy()
})
const read = () => db.transaction().execute(readConfig)
const preview = (config: KitchenConfig) => db.transaction().execute((tx) => previewConfig(tx, config))
const publish = (config: KitchenConfig, version: number) =>
  db.transaction().execute((tx) => publishConfig(tx, config, version))

it('B01 previews all four services, product/category overrides and deduplicated component targets before publishing', async () => {
  const { config, version } = await read()
  const initial = await preview(config)
  expect(initial.every((x) => !x.issue)).toBe(true)
  expect(initial.filter((x) => x.code === 'C12')).toHaveLength(12)
  config.printers.push({
    id: 'p1',
    kind: 'windows',
    address: 'local',
    width: 80,
    language: 'both',
    large: false,
  })
  config.stations.push({
    id: '汤档',
    mode: 'both',
    printers: ['p1', 'p1'],
    warningMinutes: 5,
    overdueMinutes: 10,
  })
  config.rules.push({
    id: 'soup',
    productId: 'pine-C12',
    componentId: 'soup',
    service: 'toGo',
    station: '汤档',
  })
  const routes = await preview(config)
  expect(
    routes.find((r) => r.componentId === 'soup' && r.code === 'C12' && r.service === 'toGo'),
  ).toMatchObject({ station: '汤档', printers: ['p1'], ruleIds: ['soup'] })
  expect(routes.filter((r) => r.station === '汤档')).toHaveLength(1)
  expect((await read()).version).toBe(version)
  await publish(config, version)
  await expect(publish(config, version)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
  expect(await read()).toEqual({ version: version + 1, config })
})

it('B02 rejects conflicts, missing rules, unavailable devices and invalid thresholds without replacing the live config', async () => {
  const original = await read()
  const { config, version } = original
  const printer = {
    id: 'paper',
    mode: 'paper',
    printers: ['missing'],
    warningMinutes: 10,
    overdueMinutes: 15,
  } as const
  const stations: KitchenConfig['stations'] = [...config.stations, { ...printer, printers: ['missing'] }]
  const broken = {
    ...config,
    stations,
    rules: [...config.rules, { id: 'dup', productId: 'pine-C12', station: 'paper' }],
  }
  expect((await preview(broken)).find((x) => x.code === 'C12')?.issue).toBeTruthy()
  for (const bad of [
    broken,
    { ...config, rules: [] },
    { ...config, stations },
    { ...config, receiptPrinter: 'missing' },
    { ...config, stations: [{ ...config.stations[0]!, overdueMinutes: 5 }] },
  ]) {
    await expect(publish(bad, version)).rejects.toMatchObject({ code: 'KITCHEN_ROUTE' })
    expect(await read()).toEqual(original)
  }
})

it('B02 never adds a hidden fallback for a new menu product, even on first configuration', async () => {
  const menu = demoMenu()
  menu.products.push({ ...menu.products[1]!, code: 'Z99', id: 'new-dish', categories: ['新菜'] })
  await db
    .insertInto('menu_versions')
    .values({ revision: 1, body: JSON.stringify(menu) })
    .execute()
  const { config } = await read()
  expect((await preview(config)).filter((x) => x.code === 'Z99' && x.issue)).toHaveLength(4)
  config.rules.push({ id: 'new', category: '新菜', station: '热档' })
  expect((await preview(config)).filter((x) => x.issue)).toEqual([])
})

it('B01 splits lunch components and keeps each family method on the right entrée', () => {
  const offers = compile(demoMenu(), '2026-12-30T17:00:00Z', 'store', [], 1, {})
  const lunch = offers.find((x) => x.code === 'C12')!
  const parts = components(price(lunch, ['egg', 'fried'], 0), lunch, 'first')
  expect(parts.map((x) => x.componentId)).toEqual(['main', 'soup', 'rice'])
  expect(parts.map((x) => x.zh)).toEqual(['左宗鸡午餐套餐', '蛋花汤', '炒饭'])
  expect(parts[0]?.options).toEqual([])
  const family = offers.find((x) => x.code === 'F2')!
  const mains = components(
    price(family, ['1-chicken', '1-onion', '2-beef', '2-hot'], 0),
    family,
    'second',
  )
  expect(mains.map((x) => x.componentId)).toEqual(['main1', 'main2'])
  expect(mains[0]?.modifiers.join(' ')).toContain('免葱')
  expect(mains[0]?.modifiers.join(' ')).not.toContain('加辣')
  expect(mains[1]?.modifiers.join(' ')).toContain('加辣')
})

it('B01 preview uses the same product and component keys as legacy and published snapshots', async () => {
  const { config } = await read()
  const legacy = (await db.selectFrom('menu').select('offer').execute()).map(
    (row) => JSON.parse(row.offer) as Offer,
  )
  const menu = demoMenu()
  async function check(offers: Offer[]) {
    const rows = (await preview(config)).filter((row) => row.service === 'table')
    for (const offer of offers) {
      const chosen = offer.groups.map((g) => g.options[0]!.id)
      const items = components(price(offer, chosen, 0), offer, 'p')
      const keys = items.map((item) => [item.productId, item.componentId])
      expect(keys).toEqual(
        rows.filter((row) => row.code === offer.code).map((row) => [row.productId, row.componentId]),
      )
      expect(items.every((item) => item.productId === 'pine-' + offer.code)).toBe(true)
    }
  }
  await check(legacy)
  await db
    .insertInto('menu_versions')
    .values({ revision: 2, body: JSON.stringify(menu) })
    .execute()
  await check(compile(menu, '2026-12-30T17:00:00Z', 'store', []))
})

it('B02 limits TCP to private IPv4 or loopback port 9100 and Windows to named local queues', async () => {
  const { config, version } = await read()
  const printer = (
    address: string,
    kind: 'tcp' | 'windows' = 'tcp',
    id = 'p1',
  ): KitchenConfig['printers'][number] => ({
    id,
    kind,
    address,
    width: 80,
    language: 'zh',
    large: false,
  })
  for (const printers of [
    [printer('192.168.1.25'), printer('192.168.1.25:9100', 'tcp', 'p2')],
    [printer('Room A', 'windows'), printer('ROOM A', 'windows', 'p2')],
    [printer('remote/queue', 'windows')],
    [printer('\\\\remote\\queue', 'windows')],
    ...[
      '8.8.8.8',
      'localhost',
      '172.32.0.1',
      '192.168.0.1:80',
      '10.0.0.999',
      '127.0.0.2',
      '169.254.169.254',
      '127.0.0.1:9100:25',
    ].map((address) => [printer(address)]),
  ])
    await expect(publish({ ...config, printers }, version)).rejects.toMatchObject({
      code: 'KITCHEN_ROUTE',
    })
  await publish(
    {
      ...config,
      printers: ['192.168.1.5:9100', '127.0.0.1', '172.16.32.1', '172.31.3.4', '10.0.0.1'].map(
        (address, i) => printer(address, 'tcp', String(i)),
      ),
    },
    version,
  )
})
