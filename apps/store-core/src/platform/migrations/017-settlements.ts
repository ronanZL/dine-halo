import { sql, type Kysely } from 'kysely'

// Preserve historic whole-check receipts. New receipts settle persistent split bill IDs.
export async function up(db: Kysely<unknown>) {
  for (const statement of [
    `CREATE TABLE settlements(id TEXT PRIMARY KEY,day_id TEXT NOT NULL REFERENCES days,plan_id TEXT NOT NULL,
 command_id TEXT NOT NULL UNIQUE REFERENCES commands,at TEXT NOT NULL,actor TEXT NOT NULL,terminal TEXT NOT NULL,
 tendered INTEGER NOT NULL,paid INTEGER NOT NULL CHECK(paid>0),change INTEGER NOT NULL CHECK(change>=0 AND tendered=paid+change)) STRICT`,
    `CREATE TABLE paid_bills(bill_id TEXT PRIMARY KEY REFERENCES split_bills(id),settlement_id TEXT NOT NULL REFERENCES settlements,
 detail TEXT NOT NULL CHECK(json_valid(detail))) STRICT`,
    `CREATE TABLE paid_lines(bill_id TEXT NOT NULL REFERENCES paid_bills,portion_id TEXT NOT NULL REFERENCES portions,
 order_id TEXT NOT NULL REFERENCES orders,subtotal INTEGER NOT NULL CHECK(subtotal>=0),discount INTEGER NOT NULL CHECK(discount BETWEEN 0 AND subtotal),
 tax INTEGER NOT NULL CHECK(tax>=0),total INTEGER NOT NULL CHECK(total=subtotal-discount+tax),
 origin TEXT NOT NULL REFERENCES tables,table_id TEXT NOT NULL REFERENCES tables,PRIMARY KEY(bill_id,portion_id)) STRICT`,
    'CREATE INDEX paid_by_order ON paid_lines(order_id,portion_id)',
    'CREATE INDEX paid_by_portion ON paid_lines(portion_id)',
    'CREATE INDEX bills_by_receipt ON paid_bills(settlement_id)',
    'CREATE TABLE pending_bills(portion_id TEXT NOT NULL REFERENCES portions,bill_id TEXT NOT NULL REFERENCES split_bills(id),PRIMARY KEY(portion_id,bill_id)) STRICT',
    'CREATE TABLE split_quotes(plan_id TEXT PRIMARY KEY,token TEXT NOT NULL) STRICT',
    'CREATE TABLE cash_settings(id INTEGER PRIMARY KEY CHECK(id=1),amount INTEGER NOT NULL CHECK(amount>0),configured INTEGER NOT NULL) STRICT',
    'INSERT INTO cash_settings VALUES(1,5000,0)',
    'CREATE TABLE paid_notes(command_id TEXT PRIMARY KEY REFERENCES commands,portion_id TEXT NOT NULL REFERENCES portions,note TEXT NOT NULL,actor TEXT NOT NULL,at TEXT NOT NULL) STRICT',
  ])
    await sql.raw(statement).execute(db)
}
