import { sql, type Kysely } from 'kysely'

export async function up(db: Kysely<unknown>) {
  await sql`ALTER TABLE portions ADD COLUMN held_at TEXT CHECK(held_at IS NULL OR status='unsent')`.execute(
    db,
  )
}
