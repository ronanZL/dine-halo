import { sql, type Kysely } from 'kysely'
export async function up(db: Kysely<unknown>) {
  for (const statement of [
    'CREATE TABLE menu_draft(id INTEGER PRIMARY KEY,version INTEGER NOT NULL,revision INTEGER NOT NULL,body TEXT NOT NULL CHECK(json_valid(body))) STRICT',
    'CREATE TABLE menu_versions(revision INTEGER PRIMARY KEY,body TEXT NOT NULL CHECK(json_valid(body))) STRICT',
    'CREATE TABLE controls(id INTEGER PRIMARY KEY,version INTEGER NOT NULL,body TEXT NOT NULL CHECK(json_valid(body))) STRICT',
    "INSERT INTO controls VALUES(1,1,'[]')",
    'CREATE TABLE swaps(original TEXT PRIMARY KEY REFERENCES portions,order_id TEXT NOT NULL REFERENCES orders,replacement TEXT UNIQUE, feedback TEXT NOT NULL CHECK(json_valid(feedback))) STRICT',
    'ALTER TABLE stock_pools ADD COLUMN version INTEGER NOT NULL DEFAULT 1',
    "ALTER TABLE stock_pools ADD COLUMN mode TEXT NOT NULL DEFAULT 'total'",
    'ALTER TABLE stock_pools ADD COLUMN cycle INTEGER NOT NULL DEFAULT 1',
    'ALTER TABLE stock_pools ADD COLUMN quota INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE stock_returns RENAME TO old_returns',
    'ALTER TABLE stock_debits RENAME TO old_debits',
    'CREATE TABLE stock_debits(portion_id TEXT NOT NULL REFERENCES portions,position INTEGER NOT NULL,pool_id TEXT NOT NULL REFERENCES stock_pools,cycle INTEGER NOT NULL,command_id TEXT NOT NULL REFERENCES kitchen_batches,PRIMARY KEY(portion_id,position)) STRICT',
    'INSERT INTO stock_debits SELECT portion_id,0,pool_id,1,command_id FROM old_debits',
    'CREATE TABLE stock_returns(portion_id TEXT NOT NULL,position INTEGER NOT NULL,command_id TEXT NOT NULL REFERENCES kitchen_tickets,quantity INTEGER NOT NULL CHECK(quantity=1),reason TEXT NOT NULL,approved_by TEXT NOT NULL,PRIMARY KEY(portion_id,position),FOREIGN KEY(portion_id,position) REFERENCES stock_debits) STRICT',
    'INSERT INTO stock_returns SELECT portion_id,0,command_id,quantity,reason,approved_by FROM old_returns',
    'DROP TABLE old_returns',
    'DROP TABLE old_debits',
  ])
    await sql.raw(statement).execute(db)
}
