import { sql, type Kysely } from 'kysely'
export async function up(db: Kysely<unknown>) {
  await sql`ALTER TABLE m9_store ADD COLUMN enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1))`.execute(
    db,
  )
  await sql`ALTER TABLE m9_inbox ADD COLUMN sent TEXT`.execute(db)
  await sql`CREATE UNIQUE INDEX m9_decision ON m9_audit(request) WHERE action='toggle'`.execute(db)
  // Legacy source preferences must never opt an upgraded host into accepting new orders.
  await sql`DELETE FROM m10_settings WHERE key='web'`.execute(db)
}
