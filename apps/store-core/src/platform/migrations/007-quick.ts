import { sql, type Kysely } from 'kysely'
export async function up(db: Kysely<unknown>) {
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS session_day_ref ON sessions(id,day_id)`.execute(db)
  await sql`CREATE TABLE quick_sessions(
 session_id TEXT PRIMARY KEY NOT NULL,
 day_id TEXT NOT NULL REFERENCES days,
 pickup INTEGER NOT NULL CHECK(pickup>0),
 mode TEXT NOT NULL CHECK(mode IN ('toGo','eatIn')),
 UNIQUE(day_id,pickup),
 FOREIGN KEY(session_id,day_id) REFERENCES sessions(id,day_id)
)`.execute(db)
}
