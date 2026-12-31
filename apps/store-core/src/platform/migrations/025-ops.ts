import { sql, type Kysely } from 'kysely'
export const downSQL = 'DROP TABLE IF EXISTS m12_log; DROP TABLE IF EXISTS m12_config;'
export async function up(db: Kysely<unknown>) {
  await sql`CREATE TABLE m12_log(seq INTEGER PRIMARY KEY,id TEXT,actor TEXT NOT NULL,terminal TEXT NOT NULL,request TEXT NOT NULL,at INTEGER NOT NULL,action TEXT NOT NULL,fingerprint TEXT,result TEXT,problem TEXT) STRICT`.execute(
    db,
  )
  await sql`CREATE UNIQUE INDEX m12_once ON m12_log(id) WHERE result IS NOT NULL`.execute(db)
  await sql`CREATE TABLE m12_config(key TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT`.execute(db)
}
