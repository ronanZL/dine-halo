import { sql, type Kysely } from 'kysely'

export async function up(db: Kysely<unknown>) {
  await sql`CREATE TABLE dining_policy(
    id INTEGER PRIMARY KEY CHECK(id=1),
    mode TEXT NOT NULL CHECK(mode IN ('manual','auto')),
    version INTEGER NOT NULL CHECK(version>0)
  ) STRICT`.execute(db)
  await sql`INSERT INTO dining_policy VALUES(1,'manual',1)`.execute(db)
  await sql`CREATE TABLE dining_sessions(
    session_id TEXT PRIMARY KEY REFERENCES sessions,
    version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
    guests INTEGER, present INTEGER, server TEXT, settled_at TEXT,
    CHECK((guests IS NULL AND present IS NULL) OR
      (guests IS NOT NULL AND present IS NOT NULL AND guests BETWEEN 1 AND 2147483647 AND present BETWEEN 0 AND guests))
  ) STRICT`.execute(db)
  // Historical assignments prove table service, never party size or server.
  await sql`INSERT INTO dining_sessions(session_id) SELECT DISTINCT session_id FROM assignments`.execute(
    db,
  )
}
