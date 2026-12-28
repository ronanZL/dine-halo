import { sql, type Kysely } from 'kysely'
export async function up(db: Kysely<unknown>) {
  await sql`CREATE TABLE pickups(
order_id TEXT PRIMARY KEY NOT NULL REFERENCES orders,
source TEXT NOT NULL CHECK(source IN ('counter','phone')),
name TEXT,tail TEXT, due TEXT,zone TEXT NOT NULL,
queued TEXT,ready TEXT,collected TEXT,actor TEXT,terminal TEXT,
CHECK((name IS NULL AND due IS NULL AND tail IS NULL) OR (name IS NOT NULL AND due IS NOT NULL)),
CHECK(tail IS NULL OR tail GLOB '[0-9][0-9][0-9][0-9]'),
CHECK(ready IS NULL OR queued IS NOT NULL),
CHECK(collected IS NULL OR (ready IS NOT NULL AND actor IS NOT NULL AND terminal IS NOT NULL))
)`.execute(db)
  // No evidence of delivery exists for historical paid orders.
  await sql`INSERT INTO pickups(order_id,source,zone,queued)
SELECT o.id,'counter',(SELECT zone FROM stores LIMIT 1),
CASE WHEN q.mode='toGo' AND o.status='sent' THEN (SELECT MIN(created) FROM tasks WHERE order_id=o.id) END
FROM orders o JOIN quick_sessions q ON q.session_id=o.session_id
WHERE o.status IN ('draft','sent')`.execute(db)
}
