import { sql, type Kysely } from 'kysely'

export const downSQL =
  'DROP TABLE IF EXISTS m8_log; DROP TABLE IF EXISTS m8_links; DROP TABLE IF EXISTS m8_entries; DROP TABLE IF EXISTS m8_days;'
export async function up(db: Kysely<unknown>) {
  for (const statement of [
    'CREATE TABLE m8_days(day TEXT PRIMARY KEY REFERENCES days(id),body TEXT NOT NULL CHECK(json_valid(body))) STRICT',
    'CREATE TABLE m8_links(op TEXT PRIMARY KEY REFERENCES commands(id),shift TEXT NOT NULL) STRICT',
    'CREATE TABLE m8_entries(ref TEXT NOT NULL,day TEXT NOT NULL REFERENCES days(id),account TEXT NOT NULL,shift TEXT NOT NULL,amount INTEGER NOT NULL,kind TEXT NOT NULL,actor TEXT NOT NULL,at TEXT NOT NULL,reason TEXT NOT NULL,attachment TEXT NOT NULL,PRIMARY KEY(ref,account)) STRICT',
    'CREATE INDEX m8_entry_day ON m8_entries(day,shift)',
    'CREATE TABLE m8_log(seq INTEGER PRIMARY KEY,command TEXT NOT NULL,actor TEXT NOT NULL,terminal TEXT NOT NULL,request TEXT NOT NULL,at TEXT NOT NULL,body TEXT NOT NULL,result TEXT,problem TEXT) STRICT',
    'CREATE UNIQUE INDEX m8_once ON m8_log(command) WHERE result IS NOT NULL',
  ])
    await sql.raw(statement).execute(db)
}
