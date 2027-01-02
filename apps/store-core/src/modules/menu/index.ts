import { isDeepStrictEqual } from 'node:util'
import { canApprove } from '../staff/index.ts'
import { type Catalog, type Command } from '@dinehalo/contracts'
import { activeSettings } from '../settings/index.ts'
import {
  effectiveTax,
  inService,
  compile,
  validateMenu,
  type Offer,
  type Menu,
  type PriceSnapshot,
} from '@dinehalo/pricing'
import { sql } from 'kysely'
import type { Tx } from '../../platform/schema.ts'
import { requireRule } from '../../platform/errors.ts'
export async function catalog(tx: Tx): Promise<Catalog> {
  const c = await tx.selectFrom('controls').selectAll().executeTakeFirstOrThrow()
  const draft = await tx.selectFrom('menu_draft').selectAll().executeTakeFirst()
  return {
    draft: draft
      ? { version: draft.version, revision: draft.revision, menu: JSON.parse(draft.body) }
      : null,
    revision: c.version,
    overrides: JSON.parse(c.body),
    history: (await tx.selectFrom('menu_versions').orderBy('revision').selectAll().execute()).map((r) =>
      JSON.parse(r.body),
    ),
    pools: await tx.selectFrom('stock_pools').selectAll().orderBy('id').execute(),
    swaps: await tx.selectFrom('swaps').selectAll().execute(),
  }
}
export async function current(tx: Tx, at: string, c: Catalog): Promise<Offer[]> {
  const menu = c.history.at(-1)
  const settings = await activeSettings(tx)
  const { zone, tax_bps } = await tx
    .selectFrom('stores')
    .select(['zone', 'tax_bps'])
    .executeTakeFirstOrThrow()
  if (!menu) {
    const raw: Offer[] = (
      await tx
        .selectFrom('menu')
        .select('offer')
        .orderBy(sql`rowid`)
        .execute()
    ).map((r) => JSON.parse(r.offer))
    if (!settings) return raw
    const open = inService(settings.data, zone, at)
    return raw.map((o) => ({
      ...o,
      zone,
      tax: effectiveTax(settings.data, o.code, o.tax ?? tax_bps),
      basis: 'settings-' + settings.version,
      ...(open ? {} : { blocked: '非营业时间' }),
    }))
  }
  const remaining = Object.fromEntries(
    c.pools.filter((p) => p.mode !== 'unlimited').map((p) => [p.id, p.remaining]),
  )
  return compile({ ...menu, zone }, at, 'store', c.overrides, c.revision, remaining, settings?.data).map(
    (o) => (settings ? { ...o, basis: o.basis + '@' + settings.version } : o),
  )
}
export async function authorize(
  tx: Tx,
  c: { actor?: string | undefined; approvedBy?: string | undefined; reason?: string | undefined },
) {
  requireRule(c.approvedBy && (await canApprove(tx, c.actor, c.approvedBy)), 'APPROVAL_REQUIRED')
  requireRule(c.reason?.trim(), 'REASON_REQUIRED')
}
export async function manage(
  tx: Tx,
  c: Extract<Command, { kind: 'saveMenu' | 'activate' | 'adjust' | 'override' }>,
  at: string,
) {
  await authorize(tx, c)
  const cat = await catalog(tx)
  if (c.kind === 'adjust') {
    const pool = cat.pools.find((p) => p.id === c.pool)
    requireRule(pool && pool.version === c.version, 'VERSION_CONFLICT')
    const changing = c.mode !== 'add' && c.mode !== 'set'
    const mode = changing ? c.mode : pool.mode
    const remaining = c.mode === 'add' ? pool.remaining + c.amount : c.amount
    requireRule((changing || mode !== 'unlimited') && remaining <= 9999999, 'INVALID')
    if (mode !== pool.mode) {
      const unsent = await tx
        .selectFrom('portions')
        .select(['snapshot', 'original_offer'])
        .where('status', '=', 'unsent')
        .execute()
      const links = await tx
        .selectFrom('stock_links')
        .selectAll()
        .where('pool_id', '=', pool.id)
        .execute()
      requireRule(
        !unsent.some((row) => {
          const s: PriceSnapshot = JSON.parse(row.snapshot)
          return s.choices.some((o) => o.pool === pool.id) || links.some((l) => l.code === s.code)
        }),
        'UNSENT',
      )
    }
    await tx
      .updateTable('stock_pools')
      .set({
        remaining,
        mode,
        quota: changing ? remaining : pool.quota,
        version: pool.version + 1,
        cycle: pool.cycle + Number(mode !== pool.mode),
      })
      .where('id', '=', pool.id)
      .execute()
    return { entityId: pool.id, orderTransition: JSON.stringify({ pool, mode, remaining }) }
  }
  requireRule(cat.revision === c.revision, 'MENU_CHANGED')
  const version = c.revision + 1
  const previous = cat.history.at(-1)
  let overrides = cat.overrides.filter((o) => !o.until || o.until > at)
  if (c.kind === 'saveMenu' || c.kind === 'activate')
    requireRule((c.draftVersion ?? 0) === (cat.draft?.version ?? 0), 'MENU_CHANGED')
  if (c.kind === 'saveMenu') {
    const saved = { revision: c.revision, version: c.draftVersion + 1, body: JSON.stringify(c.menu) }
    await tx
      .insertInto('menu_draft')
      .values({ id: 1, ...saved })
      .onConflict((x) => x.column('id').doUpdateSet(saved))
      .execute()
    return { entityId: 'pine', version: saved.version, orderTransition: '保存草稿' }
  }
  if (c.kind === 'activate') {
    await tx.deleteFrom('menu_draft').execute()
    const menu: Menu = c.menu
    requireRule(!validateMenu(menu).length, 'INVALID_MENU')
    for (const o of overrides.filter((o) => o.amount !== null)) {
      const code = o.target.split(':')[0]
      const old = previous?.products.find((p) => p.code === code)
      const next = menu.products.find((p) => p.code === code)
      requireRule(
        old &&
          next &&
          isDeepStrictEqual({ station: '热档', ...old }, { station: '热档', ...next }) &&
          previous?.fried === menu.fried,
        'INVALID_MENU',
      )
    }
    for (const product of menu.products) {
      const prior = previous?.products.find((p) => p.code === product.code)
      requireRule(!prior || prior.id === product.id, 'INVALID_MENU')
    }
    for (const limit of overrides)
      requireRule(
        !previous?.products.some(
          (v) =>
            limit.target.split(':')[0] === v.code &&
            !menu.products.some((n) => n.id === v.id && n.code === v.code),
        ),
        'INVALID_MENU',
      )
    const unsent = await tx
      .selectFrom('portions as p')
      .innerJoin('items as i', 'i.id', 'p.item_id')
      .select(['i.code', 'p.snapshot'])
      .where('p.status', '=', 'unsent')
      .execute()
    const links = await tx.selectFrom('stock_links').selectAll().execute()
    const nextOffers = compile(menu, at, 'store', [], version)
    for (const { code, snapshot } of unsent) {
      const item: PriceSnapshot = JSON.parse(snapshot)
      const candidate = nextOffers.find((o) => o.code === code)
      requireRule(
        candidate &&
          item.choices.every((v) =>
            candidate.groups.some((g) => g.id === v.group && g.options.some((o) => o.id === v.id)),
          ),
        'UNSENT',
      )
      const next = menu.products.find((p) => p.code === code)
      const old = links.find((l) => l.code === code)
      const original = previous?.products.find((p) => p.code === code)
      requireRule(
        (!original || original.spec === next?.spec) && (item.units ?? 1) === (next?.units ?? 1),
        'UNSENT',
      )
      requireRule(
        next &&
          !next.archived &&
          !next.storeOff &&
          (old ? next.pool === old.pool_id && next.template !== 'pair' : next.template === 'pair'),
        'UNSENT',
      )
    }
    const pools = new Set(
      menu.products.flatMap((p) => (p.template === 'pair' ? ['general-tso', 'beef'] : [p.pool])),
    )
    for (const id of pools)
      await tx
        .insertInto('stock_pools')
        .values({ id, remaining: 20 })
        .onConflict((x) => x.doNothing())
        .execute()
    for (const o of nextOffers) {
      const offer = JSON.stringify(o)
      await tx
        .insertInto('menu')
        .values({ code: o.code, offer })
        .onConflict((x) => x.column('code').doUpdateSet({ offer }))
        .execute()
      await tx.deleteFrom('stock_links').where('code', '=', o.code).execute()
      if (!o.family)
        await tx.insertInto('stock_links').values({ code: o.code, pool_id: o.pool! }).execute()
    }
    await tx
      .insertInto('menu_versions')
      .values({ revision: version, body: JSON.stringify(menu) })
      .execute()
    if (
      !(await activeSettings(tx)) &&
      !(await tx.selectFrom('days').select('id').where('closed', 'is', null).executeTakeFirst())
    )
      await tx.updateTable('stores').set({ zone: menu.zone, cutoff: menu.cutoff }).execute()
  } else {
    requireRule(previous && c.target.trim(), 'INVALID_MENU')
    const { target, amount, channel } = c
    const offers = compile(previous, at, 'store', [])
    const product = offers.find((o) => o.code === target)
    const option = offers.some((o) =>
      o.groups.some((g) =>
        g.options.some((v) => o.code + ':' + v.id === target && !v.id.endsWith('-none')),
      ),
    )
    const shared = offers.some((o) =>
      o.groups.some((g) => g.options.some((v) => 'option:' + v.id === target)),
    )
    requireRule(
      c.remove ||
        product ||
        option ||
        (amount === null && (shared || cat.pools.some((p) => 'pool:' + p.id === target))),
      'INVALID',
    )
    requireRule(c.remove || !product || amount !== 0, 'INVALID')
    overrides = overrides.filter(
      (o) =>
        !(o.target === target && o.channel === channel && (amount === null) === (o.amount === null)),
    )
    if (!c.remove) {
      if (amount !== null)
        requireRule(
          c.minutes &&
            channel === 'store' &&
            previous.products.some((p) => p.code === target || target.startsWith(p.code + ':')),
          'INVALID',
        )
      overrides.push({
        target,
        amount,
        channel,
        until: c.minutes ? new Date(Date.parse(at) + c.minutes * 60000).toISOString() : '',
        reason: c.reason!.trim(),
      })
    }
  }
  await tx
    .updateTable('controls')
    .set({ version, body: JSON.stringify(overrides) })
    .execute()
  return {
    entityId: 'pine',
    version,
    orderTransition: JSON.stringify({
      from: c.revision,
      to: version,
      overrides,
      previous: cat.overrides,
    }),
  }
}
