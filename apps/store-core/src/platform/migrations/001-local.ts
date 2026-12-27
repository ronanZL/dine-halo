import { sql, type Kysely } from 'kysely'
const statements = [
  'CREATE TABLE stores(id TEXT PRIMARY KEY, zh TEXT NOT NULL, en TEXT NOT NULL, zone TEXT NOT NULL, cutoff INTEGER NOT NULL CHECK(cutoff BETWEEN 0 AND 23), tax_bps INTEGER NOT NULL CHECK(tax_bps BETWEEN 0 AND 10000))',
  'CREATE TABLE tables(id TEXT PRIMARY KEY, seats INTEGER NOT NULL CHECK(seats>0))',
  'CREATE TABLE menu(code TEXT PRIMARY KEY, offer TEXT NOT NULL CHECK(json_valid(offer)))',
  'CREATE TABLE days(id TEXT PRIMARY KEY, date TEXT NOT NULL, opened TEXT NOT NULL, closed TEXT, report TEXT, CHECK((closed IS NULL)=(report IS NULL)))',
  'CREATE UNIQUE INDEX one_active_day ON days((1)) WHERE closed IS NULL',
  'CREATE TABLE sessions(id TEXT PRIMARY KEY, day_id TEXT NOT NULL REFERENCES days, started TEXT NOT NULL, completed TEXT)',
  'CREATE TABLE assignments(session_id TEXT NOT NULL REFERENCES sessions, table_id TEXT NOT NULL REFERENCES tables, released TEXT, PRIMARY KEY(session_id,table_id))',
  'CREATE UNIQUE INDEX one_active_table ON assignments(table_id) WHERE released IS NULL',
  "CREATE TABLE orders(id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions, version INTEGER NOT NULL CHECK(version>0), status TEXT NOT NULL CHECK(status IN ('draft','sent','paid','cancelled')), created TEXT NOT NULL)",
  'CREATE TABLE items(id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders, code TEXT NOT NULL, UNIQUE(order_id,code))',
  'CREATE TABLE portions(id TEXT PRIMARY KEY, item_id TEXT NOT NULL REFERENCES items, snapshot TEXT NOT NULL CHECK(json_valid(snapshot)), total INTEGER NOT NULL CHECK(total>=0), tax INTEGER NOT NULL CHECK(tax BETWEEN 0 AND total))',
  "CREATE TABLE checks(id TEXT PRIMARY KEY, order_id TEXT NOT NULL UNIQUE REFERENCES orders, due INTEGER NOT NULL CHECK(due>=0), status TEXT NOT NULL CHECK(status IN ('open','paid')))",
  "CREATE TABLE payments(id TEXT PRIMARY KEY, check_id TEXT NOT NULL UNIQUE REFERENCES checks, method TEXT NOT NULL CHECK(method='cash'), tendered INTEGER NOT NULL, paid INTEGER NOT NULL CHECK(paid>=0), change INTEGER NOT NULL CHECK(change>=0 AND tendered=paid+change), at TEXT NOT NULL)",
  'CREATE TABLE commands(id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, result TEXT)',
  "CREATE TABLE tasks(id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders, portion_id TEXT NOT NULL UNIQUE REFERENCES portions, command_id TEXT NOT NULL REFERENCES commands, created TEXT NOT NULL, status TEXT NOT NULL CHECK(status='pending'))",
  "CREATE TABLE audit(seq INTEGER PRIMARY KEY, at TEXT NOT NULL, day_id TEXT, entity_id TEXT NOT NULL, actor TEXT NOT NULL, terminal TEXT NOT NULL, kind TEXT NOT NULL, command_id TEXT NOT NULL, request_id TEXT NOT NULL, outcome TEXT NOT NULL CHECK(outcome IN ('success','failure')), detail TEXT NOT NULL)",
  'CREATE INDEX audit_command ON audit(command_id)',
]
export async function up(db: Kysely<unknown>) {
  for (const statement of statements)
    await sql.raw(statement + ' ' + (statement.startsWith('CREATE TABLE') ? 'STRICT' : '')).execute(db)
}
