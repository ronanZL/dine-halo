import { sql, type Kysely } from 'kysely'

export async function up(db: Kysely<unknown>) {
  // The role CHECK requires a table rebuild. Temporarily park both sets of
  // dependents on the same connection, leaving FK enforcement on throughout.
  for (const statement of [
    `CREATE TABLE employees_019(
      id TEXT PRIMARY KEY,name TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('server','cashier','manager','owner','kitchen','expo')),
      active INTEGER NOT NULL CHECK(active IN (0,1)),temporary INTEGER NOT NULL CHECK(temporary IN (0,1)),
      pin TEXT UNIQUE,
      stations TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(stations) AND json_type(stations)='array'),
      CHECK((role='kitchen')=(json_array_length(stations)>0))) STRICT`,
    `INSERT INTO employees_019(id,name,role,active,temporary,pin)
      SELECT id,name,role,active,temporary,pin FROM employees`,
    'CREATE TEMP TABLE sessions_019 AS SELECT * FROM identity_sessions',
    'CREATE TEMP TABLE pairs_019 AS SELECT * FROM identity_pairs',
    'DELETE FROM identity_sessions',
    'DELETE FROM identity_pairs',
    'DROP TABLE employees',
    'ALTER TABLE employees_019 RENAME TO employees',
    'INSERT INTO identity_sessions SELECT * FROM sessions_019',
    'INSERT INTO identity_pairs SELECT * FROM pairs_019',
    'DROP TABLE sessions_019',
    'DROP TABLE pairs_019',
    // All legacy task rows carry "pending", including historical sales.
    // Preserve evidence for review without creating any sendable work.
    `CREATE TABLE kitchen_legacy(
      task_id TEXT PRIMARY KEY REFERENCES tasks,
      reviewed_at INTEGER,reviewer TEXT REFERENCES employees,reason TEXT,
      CHECK((reviewed_at IS NULL AND reviewer IS NULL AND reason IS NULL)
        OR (reviewed_at IS NOT NULL AND reviewer IS NOT NULL AND reason IS NOT NULL AND length(trim(reason))>0))
    ) STRICT`,
    `INSERT INTO kitchen_legacy(task_id)
      SELECT t.id FROM tasks t JOIN orders o ON o.id=t.order_id
      LEFT JOIN pickups p ON p.order_id=o.id
      WHERE o.status NOT IN ('paid','cancelled')
         OR (o.status='paid' AND p.queued IS NOT NULL AND p.collected IS NULL)`,
  ])
    await sql.raw(statement).execute(db)
}
