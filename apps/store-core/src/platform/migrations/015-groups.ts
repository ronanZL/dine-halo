import { sql, type Kysely } from 'kysely'

// Existing visits, checks and kitchen history retain their identifiers.
export async function up(db: Kysely<unknown>) {
  for (const statement of [
    `CREATE TABLE dining_groups(id TEXT PRIMARY KEY,day_id TEXT NOT NULL REFERENCES days,
 created TEXT NOT NULL,ended TEXT) STRICT`,
    `CREATE TABLE group_members(group_id TEXT NOT NULL REFERENCES dining_groups,
 session_id TEXT NOT NULL REFERENCES dining_sessions,source TEXT NOT NULL REFERENCES tables,
 location TEXT NOT NULL REFERENCES tables,previous_server TEXT,position INTEGER NOT NULL,
 ended TEXT,PRIMARY KEY(group_id,session_id),UNIQUE(group_id,position)) STRICT`,
    'CREATE UNIQUE INDEX active_group ON group_members(session_id) WHERE ended IS NULL',
    `CREATE TABLE vacancies(id TEXT PRIMARY KEY, group_id TEXT NOT NULL REFERENCES dining_groups,
 table_id TEXT NOT NULL REFERENCES tables,at TEXT NOT NULL,cleared TEXT) STRICT`,
    'CREATE UNIQUE INDEX pending_clear ON vacancies(table_id) WHERE cleared IS NULL',
    `CREATE TABLE shared_portions(portion_id TEXT PRIMARY KEY REFERENCES portions,
 group_id TEXT NOT NULL REFERENCES dining_groups,resolved TEXT) STRICT`,
  ])
    await sql.raw(statement).execute(db)
}
