import { sql, type Kysely } from 'kysely'
import type { Settings } from '@dinehalo/contracts'
import type { Menu } from '@dinehalo/pricing'
export async function up(db: Kysely<unknown>) {
  await sql`CREATE TABLE day_context(day_id TEXT PRIMARY KEY REFERENCES days,zone TEXT NOT NULL,cutoff INTEGER NOT NULL,estimated INTEGER NOT NULL) STRICT`.execute(
    db,
  )
  await sql`INSERT INTO day_context SELECT d.id,COALESCE((SELECT p.zone FROM pickups p JOIN orders o ON o.id=p.order_id JOIN sessions se ON se.id=o.session_id WHERE se.day_id=d.id LIMIT 1),s.zone),s.cutoff,d.closed IS NOT NULL FROM days d CROSS JOIN stores s`.execute(
    db,
  )
  await sql`CREATE TABLE setting_logos(id INTEGER PRIMARY KEY, image TEXT NOT NULL UNIQUE) STRICT`.execute(
    db,
  )
  // A code may have been reused. Do not silently pick the most recent owner.
  const ids = new Map<string, Set<string>>()
  function remember(code: string, id: string) {
    const set = ids.get(code) ?? new Set<string>()
    set.add(id)
    ids.set(code, set)
  }
  for (const code of ['C12', 'A01', 'A02', 'D18', 'N02', 'T01', 'D12']) remember(code, 'pine-' + code)
  const menus = await sql<{ body: string }>`SELECT body FROM menu_versions`.execute(db)
  for (const row of menus.rows)
    for (const p of (JSON.parse(row.body) as Menu).products) remember(p.code, p.id)
  const versions = await sql<{
    version: number
    body: string
  }>`SELECT version,body FROM settings`.execute(db)
  for (const row of versions.rows) {
    const data: Settings = JSON.parse(row.body)
    for (const r of data.rules) {
      const owners = ids.get(r.code)
      r.productId = owners?.size === 1 ? [...owners][0]! : ''
    }
    const seen = new Set<string>()
    for (const r of data.rules) {
      if (data.rules.some((other) => other !== r && other.productId === r.productId))
        seen.add(r.productId!)
    }
    for (const r of data.rules) if (seen.has(r.productId!)) r.productId = ''
    if (data.logo) {
      await sql`INSERT OR IGNORE INTO setting_logos(image) VALUES(${data.logo})`.execute(db)
      const result = await sql<{
        id: number
      }>`SELECT id FROM setting_logos WHERE image=${data.logo}`.execute(db)
      data.logo = String(result.rows[0]!.id)
    }
    await sql`UPDATE settings SET body=${JSON.stringify(data)} WHERE version=${row.version}`.execute(db)
  }
}
