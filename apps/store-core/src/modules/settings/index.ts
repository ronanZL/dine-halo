import { canApprove } from '../staff/index.ts'
import { type SettingsVersion, type Settings, type Command } from '@dinehalo/contracts'
import { settingsIssue, type Menu } from '@dinehalo/pricing'
import { requireRule } from '../../platform/errors.ts'
import type { Tx } from '../../platform/schema.ts'

export async function activeSettings(tx: Tx) {
  const row = await tx
    .selectFrom('settings')
    .select(['body', 'version'])
    .orderBy('version', 'desc')
    .executeTakeFirst()
  return row ? { data: JSON.parse(row.body) as Settings, version: row.version } : undefined
}
export async function settingsArchive(tx: Tx) {
  const rows = await settingsHistory(tx, true)
  const logos = Object.fromEntries(
    (await tx.selectFrom('setting_logos').selectAll().execute()).map((r) => [r.id, r.image]),
  )
  return { rows, logos }
}
export async function settingsHistory(tx: Tx, archive = false): Promise<SettingsVersion[]> {
  const query = tx.selectFrom('settings').selectAll().orderBy('version', 'desc')
  const rows = await (archive ? query : query.limit(1)).execute()
  if (rows.length) {
    const versions = rows.map(({ body, ...meta }) => ({ ...meta, data: JSON.parse(body) as Settings }))
    const current = versions[0]!.data
    if (!archive && current.logo)
      current.logo = (
        await tx
          .selectFrom('setting_logos')
          .select('image')
          .where('id', '=', Number(current.logo))
          .executeTakeFirstOrThrow()
      ).image
    return versions
  }
  const store = await tx.selectFrom('stores').selectAll().executeTakeFirstOrThrow()
  const latest = await tx
    .selectFrom('menu_versions')
    .select('body')
    .orderBy('revision', 'desc')
    .executeTakeFirst()
  const m: Menu | undefined = latest && JSON.parse(latest.body)
  return [
    {
      version: 0,
      at: '',
      actor: '',
      approvedBy: '',
      terminal: '',
      reason: '初始配置',
      data: {
        zh: store.zh,
        en: store.en,
        zone: m?.zone ?? store.zone,
        cutoff: m?.cutoff ?? store.cutoff,
        hours: m?.hours ?? '* 00:00-24:00',
        webHours: m?.webHours ?? '* 00:00-24:00',
        lunchHours: m?.lunchHours ?? '* 11:00-15:00',
        address: '',
        city: '',
        region: '',
        postal: '',
        phone: '',
        logo: '',
        special: [],
        groups: [],
        rules: [],
        defaultRate: null,
      },
    },
  ]
}
export async function configure(tx: Tx, c: Extract<Command, { kind: 'settings' }>, at: string) {
  requireRule(c.approvedBy && (await canApprove(tx, c.actor, c.approvedBy)), 'APPROVAL_REQUIRED')
  requireRule(c.reason?.trim(), 'REASON_REQUIRED')
  const old = (await settingsHistory(tx))[0]!
  requireRule(old.version === c.version, 'VERSION_CONFLICT')
  const menu = await tx.selectFrom('controls').select('version').executeTakeFirstOrThrow()
  requireRule(menu.version === c.revision, 'MENU_CHANGED')
  const latest = await tx
    .selectFrom('menu_versions')
    .select('body')
    .orderBy('revision', 'desc')
    .executeTakeFirst()
  const products = latest
    ? (JSON.parse(latest.body) as Menu).products
    : (await tx.selectFrom('menu').select('code').execute()).map(({ code }) => ({
        code,
        id: 'pine-' + code,
      }))
  // Older clients only supplied codes. A reused code needs explicit selection.
  const legacy = new Map<string, string>()
  if (c.data.rules.some((r) => r.productId === undefined)) {
    for (const code of ['C12', 'A01', 'A02', 'D18', 'N02', 'T01', 'D12'])
      legacy.set(code, 'pine-' + code)
    for (const row of await tx.selectFrom('menu_versions').select('body').execute()) {
      for (const p of (JSON.parse(row.body) as Menu).products) {
        legacy.set(p.code, (legacy.get(p.code) ?? p.id) === p.id ? p.id : '')
      }
    }
  }
  const data = {
    ...c.data,
    rules: c.data.rules.map((r) => {
      const productId =
        r.productId ?? products.find((p) => p.code === r.code && p.id === legacy.get(r.code))?.id
      requireRule(productId, 'INVALID_SETTINGS')
      return { ...r, productId, code: products.find((p) => p.id === productId)?.code ?? r.code }
    }),
  }
  requireRule(!settingsIssue(data), 'INVALID_SETTINGS')
  let logo = ''
  if (data.logo) {
    await tx
      .insertInto('setting_logos')
      .values({ image: data.logo })
      .onConflict((c) => c.doNothing())
      .execute()
    logo = String(
      (
        await tx
          .selectFrom('setting_logos')
          .select('id')
          .where('image', '=', data.logo)
          .executeTakeFirstOrThrow()
      ).id,
    )
  }
  const version = old.version + 1
  if (!old.version) {
    const { data: initial, ...meta } = old
    await tx
      .insertInto('settings')
      .values({ ...meta, body: JSON.stringify(initial) })
      .execute()
  }
  await tx
    .insertInto('settings')
    .values({
      version,
      body: JSON.stringify({ ...data, logo }),
      at,
      actor: c.actor ?? 'Demo Lin',
      approvedBy: c.approvedBy,
      terminal: c.terminal,
      reason: c.reason!.trim(),
    })
    .execute()
  const open = await tx.selectFrom('days').select('id').where('closed', 'is', null).executeTakeFirst()
  await tx
    .updateTable('stores')
    .set({ zh: data.zh, en: data.en, ...(!open ? { zone: data.zone, cutoff: data.cutoff } : {}) })
    .execute()
  const fields = (Object.keys(data) as (keyof Settings)[]).filter(
    (k) => JSON.stringify(data[k]) !== JSON.stringify(old.data[k]),
  )
  return {
    entityId: 'pine',
    version,
    orderTransition: 'settings ' + old.version + ' -> ' + version + ' ' + fields.join(','),
  }
}
