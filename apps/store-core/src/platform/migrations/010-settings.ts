import { sql, type Kysely } from 'kysely'
export async function up(db: Kysely<unknown>) {
  await sql`CREATE TABLE settings(version INTEGER PRIMARY KEY,body TEXT NOT NULL CHECK(json_valid(body)),at TEXT NOT NULL,actor TEXT NOT NULL,approvedBy TEXT NOT NULL,terminal TEXT NOT NULL,reason TEXT NOT NULL)`.execute(
    db,
  )
}
