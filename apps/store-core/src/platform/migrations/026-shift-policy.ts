import { sql, type Kysely } from 'kysely'
export const downSQL = 'DROP TABLE IF EXISTS m8_policy;'
export async function up(db: Kysely<unknown>) {
  await sql`CREATE TABLE m8_policy(id INTEGER PRIMARY KEY,legacy INTEGER NOT NULL CHECK(legacy in (0,1))) STRICT`.execute(
    db,
  )
  await sql`INSERT INTO m8_policy VALUES(1,EXISTS(SELECT 1 FROM employees))`.execute(db)
}
