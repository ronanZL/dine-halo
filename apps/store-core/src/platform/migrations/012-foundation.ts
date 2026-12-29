import { sql, type Kysely } from 'kysely'

// Run inside initialize's BEGIN IMMEDIATE, including the migration registration.
// Keep original identifiers and cash anchors for the one-check compatibility path.
export async function up(db: Kysely<unknown>) {
  for (const statement of [
    'ALTER TABLE assignments RENAME TO old_assignments',
    'DROP INDEX one_active_table',
    `CREATE TABLE assignments(
       id INTEGER PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions,
       table_id TEXT NOT NULL REFERENCES tables, assigned TEXT NOT NULL, released TEXT) STRICT`,
    'CREATE UNIQUE INDEX one_active_table ON assignments(table_id) WHERE released IS NULL',
    'CREATE INDEX assignment_history ON assignments(session_id,id)',
    `INSERT INTO assignments(session_id,table_id,assigned,released)
       SELECT a.session_id,a.table_id,s.started,a.released FROM old_assignments a
       LEFT JOIN sessions s ON s.id=a.session_id ORDER BY a.rowid`,
    'DROP TABLE old_assignments',
    'ALTER TABLE payments RENAME TO old_payments',
    'ALTER TABLE checks RENAME TO old_checks',
    `CREATE TABLE checks(
       id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders,
       due INTEGER NOT NULL CHECK(due>=0), status TEXT NOT NULL CHECK(status IN ('open','paid','cancelled')),
       version INTEGER NOT NULL DEFAULT 1 CHECK(version>0), CHECK(status!='cancelled' OR due=0)) STRICT`,
    'CREATE INDEX checks_by_order ON checks(order_id)',
    `CREATE TABLE payments(
       id TEXT PRIMARY KEY, check_id TEXT NOT NULL UNIQUE REFERENCES checks, method TEXT NOT NULL CHECK(method='cash'),
       tendered INTEGER NOT NULL, paid INTEGER NOT NULL CHECK(paid>=0),
       change INTEGER NOT NULL CHECK(change>=0 AND tendered=paid+change), at TEXT NOT NULL) STRICT`,
    'INSERT INTO checks(id,order_id,due,status) SELECT id,order_id,due,status FROM old_checks ORDER BY rowid',
    'INSERT INTO payments SELECT * FROM old_payments ORDER BY rowid',
    'DROP TABLE old_payments',
    'DROP TABLE old_checks',
    `CREATE TABLE check_allocations(
       check_id TEXT NOT NULL REFERENCES checks, portion_id TEXT NOT NULL REFERENCES portions,
       subtotal INTEGER NOT NULL CHECK(subtotal>=0), discount INTEGER NOT NULL CHECK(discount BETWEEN 0 AND subtotal),
       tax INTEGER NOT NULL CHECK(tax>=0), total INTEGER NOT NULL CHECK(total=subtotal-discount+tax),
       PRIMARY KEY(check_id,portion_id)) STRICT`,
    'CREATE INDEX allocations_by_portion ON check_allocations(portion_id)',
    `CREATE TABLE payment_allocations(
       payment_id TEXT NOT NULL REFERENCES payments, check_id TEXT NOT NULL UNIQUE REFERENCES checks,
       amount INTEGER NOT NULL CHECK(amount>=0), PRIMARY KEY(payment_id,check_id)) STRICT`,
    `INSERT INTO check_allocations
       SELECT c.id,p.id,json_extract(p.snapshot,'$.subtotal'),coalesce(json_extract(p.snapshot,'$.discount'),0),p.tax,p.total
       FROM portions p JOIN items i ON i.id=p.item_id LEFT JOIN checks c ON c.order_id=i.order_id
       WHERE p.status='sent'`,
    'INSERT INTO payment_allocations SELECT id,check_id,paid FROM payments',
  ])
    await sql.raw(statement).execute(db)

  // Reject mismatched rows individually. Opposite errors must not cancel at day level.
  const invalid = await sql`
    SELECT 1 FROM checks c JOIN orders o ON o.id=c.order_id LEFT JOIN payments p ON p.check_id=c.id
    WHERE c.due != (SELECT coalesce(sum(a.total),0) FROM check_allocations a WHERE a.check_id=c.id)
       OR (c.status='paid') != (p.id IS NOT NULL) OR p.paid != c.due
       OR (c.status='paid') != (o.status='paid') OR (c.status='cancelled') != (o.status='cancelled')
    UNION ALL
    SELECT 1 FROM orders o LEFT JOIN checks c ON c.order_id=o.id
    WHERE (o.status IN ('sent','paid') AND c.id IS NULL) OR (o.status='draft' AND c.id IS NOT NULL)
    UNION ALL
    SELECT 1 FROM portions WHERE status='sent' AND
      (json_extract(snapshot,'$.total') IS NOT total OR json_extract(snapshot,'$.tax') IS NOT tax)
    LIMIT 1`.execute(db)
  if (invalid.rows.length || (await sql`PRAGMA foreign_key_check`.execute(db)).rows.length)
    throw new Error('012_foundation: inconsistent order, check or payment history')
}
