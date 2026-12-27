import { sql, type Kysely } from 'kysely'
import { isDeepStrictEqual } from 'node:util'
import { price, InvalidChoice, type Offer, type PriceSnapshot } from '@dinehalo/pricing'

export async function up(db: Kysely<unknown>) {
  await sql`ALTER TABLE portions ADD COLUMN seat_no INTEGER CHECK(seat_no > 0)`.execute(db)
  await sql`ALTER TABLE portions ADD COLUMN status TEXT NOT NULL DEFAULT 'unsent'
    CHECK(status IN ('unsent','sent','cancelled'))`.execute(db)
  await sql`ALTER TABLE portions ADD COLUMN original_offer TEXT CHECK(original_offer IS NULL OR json_valid(original_offer))`.execute(
    db,
  )
  await sql`UPDATE portions SET status='sent' WHERE id IN (SELECT portion_id FROM tasks)`.execute(db)

  // M1 stored only chosen options. Never invent prices for missing menu revisions.
  const drafts = await sql<{ id: string; snapshot: string; offer: string }>`
    SELECT p.id,p.snapshot,m.offer FROM portions p JOIN items i ON p.item_id=i.id
    JOIN orders o ON i.order_id=o.id JOIN menu m ON i.code=m.code WHERE o.status='draft'
  `.execute(db)
  for (const row of drafts.rows) {
    const saved: PriceSnapshot = JSON.parse(row.snapshot)
    const offer: Offer = JSON.parse(row.offer)
    if (offer.revision !== saved.revision) continue
    try {
      const original = price(
        offer,
        saved.choices.map((o) => o.id),
        saved.taxBps,
      )
      if (isDeepStrictEqual(original, saved)) {
        await sql`UPDATE portions SET original_offer=${row.offer} WHERE id=${row.id}`.execute(db)
      }
    } catch (e) {
      if (!(e instanceof InvalidChoice)) throw e
    }
  }
}
