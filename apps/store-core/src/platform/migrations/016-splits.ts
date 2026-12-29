import { sql, type Kysely } from 'kysely'

// Immutable revisions retain the source checks and the amounts as seen at each save.
// Only the current revision is reachable through split_orders.
export async function up(db: Kysely<unknown>) {
  for (const statement of [
    `CREATE TABLE split_policy(id INTEGER PRIMARY KEY CHECK(id=1), mode TEXT NOT NULL CHECK(mode IN ('table','seat'))) STRICT`,
    "INSERT INTO split_policy VALUES(1,'table')",
    `CREATE TABLE split_bills(number INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE) STRICT`,
    `CREATE TABLE split_plans(
      id TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>0),
      command_id TEXT NOT NULL REFERENCES commands, automatic INTEGER NOT NULL CHECK(automatic IN (0,1)),
      document TEXT NOT NULL CHECK(json_valid(document)), PRIMARY KEY(id,version)) STRICT`,
    `CREATE TABLE split_orders(
      order_id TEXT PRIMARY KEY REFERENCES orders, mode TEXT NOT NULL CHECK(mode IN ('seat','table')),
      plan_id TEXT, version INTEGER, CHECK((plan_id IS NULL)=(version IS NULL)),
      FOREIGN KEY(plan_id,version) REFERENCES split_plans(id,version)) STRICT`,
    `INSERT INTO split_orders(order_id,mode)
      SELECT o.id,'table' FROM orders o JOIN dining_sessions d ON d.session_id=o.session_id
      WHERE o.status='sent'`,
    'CREATE INDEX split_members ON split_orders(plan_id,version)',
  ])
    await sql.raw(statement).execute(db)
}
