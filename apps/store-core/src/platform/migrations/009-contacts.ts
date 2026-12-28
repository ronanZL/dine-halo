import { sql, type Kysely } from 'kysely'
export async function up(db: Kysely<unknown>) {
  await sql`CREATE TABLE contact_store(id INTEGER PRIMARY KEY CHECK(id=1),check_value TEXT NOT NULL)`.execute(
    db,
  )
  await sql`CREATE TABLE contacts(order_id TEXT PRIMARY KEY NOT NULL REFERENCES pickups(order_id),cipher TEXT NOT NULL,ended TEXT)`.execute(
    db,
  )
  await sql`CREATE INDEX contact_expiry ON contacts(ended)`.execute(db)
}
