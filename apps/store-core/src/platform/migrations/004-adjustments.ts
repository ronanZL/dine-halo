import { sql, type Kysely } from 'kysely'

export async function up(db: Kysely<unknown>) {
  // Keep foreign keys enabled while widening the check status constraint.
  await sql`ALTER TABLE checks RENAME TO prior_checks`.execute(db)
  await sql`ALTER TABLE payments RENAME TO prior_payments`.execute(db)
  await sql`CREATE TABLE checks(
    id TEXT PRIMARY KEY, order_id TEXT NOT NULL UNIQUE REFERENCES orders,
    due INTEGER NOT NULL CHECK(due>=0), status TEXT NOT NULL CHECK(status IN ('open','paid','cancelled')),
    CHECK(status!='cancelled' OR due=0)) STRICT`.execute(db)
  await sql`CREATE TABLE payments(
    id TEXT PRIMARY KEY, check_id TEXT NOT NULL UNIQUE REFERENCES checks, method TEXT NOT NULL CHECK(method='cash'),
    tendered INTEGER NOT NULL, paid INTEGER NOT NULL CHECK(paid>=0),
    change INTEGER NOT NULL CHECK(change>=0 AND tendered=paid+change), at TEXT NOT NULL) STRICT`.execute(
    db,
  )
  await sql`INSERT INTO checks SELECT id,order_id,due,status FROM prior_checks`.execute(db)
  await sql`INSERT INTO payments SELECT id,check_id,method,tendered,paid,change,at FROM prior_payments`.execute(
    db,
  )
  await sql`DROP TABLE prior_payments`.execute(db)
  await sql`DROP TABLE prior_checks`.execute(db)
  await sql`CREATE TABLE kitchen_tickets(
    command_id TEXT PRIMARY KEY REFERENCES commands, task_id TEXT NOT NULL REFERENCES tasks,
    kind TEXT NOT NULL CHECK(kind IN ('change','void')), created TEXT NOT NULL,
    reason TEXT NOT NULL, approved_by TEXT, seat_no INTEGER CHECK(seat_no>0),
    original TEXT NOT NULL CHECK(json_valid(original)),
    replacement TEXT CHECK(replacement IS NULL OR json_valid(replacement)),
    CHECK((kind='void')=(replacement IS NULL))) STRICT`.execute(db)
  await sql`CREATE UNIQUE INDEX one_void_per_task ON kitchen_tickets(task_id) WHERE kind='void'`.execute(
    db,
  )
  await sql`CREATE TABLE stock_returns(
    portion_id TEXT PRIMARY KEY REFERENCES stock_debits, command_id TEXT NOT NULL UNIQUE REFERENCES kitchen_tickets,
    quantity INTEGER NOT NULL CHECK(quantity=1), reason TEXT NOT NULL, approved_by TEXT NOT NULL) STRICT`.execute(
    db,
  )
}
