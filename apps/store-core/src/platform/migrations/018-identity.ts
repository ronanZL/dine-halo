import { sql, type Kysely } from 'kysely'

// Historic actor names are audit facts, never login accounts.
export async function up(db: Kysely<unknown>) {
  for (const statement of [
    `CREATE TABLE identity_config(
      id INTEGER PRIMARY KEY CHECK(id=1),length INTEGER NOT NULL CHECK(length IN (4,6)),
      key_check TEXT NOT NULL,recovery TEXT NOT NULL) STRICT`,
    `CREATE TABLE employees(
      id TEXT PRIMARY KEY,name TEXT NOT NULL,role TEXT NOT NULL CHECK(role IN ('server','cashier','manager','owner')),
      active INTEGER NOT NULL CHECK(active IN (0,1)),temporary INTEGER NOT NULL CHECK(temporary IN (0,1)),
      pin TEXT UNIQUE) STRICT`,
    `CREATE TABLE identity_devices(
      id TEXT PRIMARY KEY,name TEXT NOT NULL,secret TEXT NOT NULL UNIQUE,
      limits TEXT NOT NULL CHECK(json_valid(limits))) STRICT`,
    `CREATE TABLE identity_sessions(
      token TEXT PRIMARY KEY,device_id TEXT NOT NULL UNIQUE REFERENCES identity_devices,
      employee_id TEXT NOT NULL UNIQUE REFERENCES employees,expires INTEGER NOT NULL) STRICT`,
    'CREATE TABLE identity_reserved(pin TEXT PRIMARY KEY,until_ms INTEGER NOT NULL) STRICT',
    'CREATE TABLE identity_receipts(id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,result TEXT NOT NULL CHECK(json_valid(result))) STRICT',
    `CREATE TABLE identity_pairs(
      code TEXT PRIMARY KEY,name TEXT NOT NULL,expires INTEGER NOT NULL,issuer TEXT NOT NULL REFERENCES employees) STRICT`,
    `CREATE TABLE identity_audit(
      seq INTEGER PRIMARY KEY,at INTEGER NOT NULL,action TEXT NOT NULL,actor TEXT NOT NULL,
      target TEXT NOT NULL,device TEXT NOT NULL,detail TEXT NOT NULL,success INTEGER NOT NULL CHECK(success IN (0,1))) STRICT`,
    'CREATE INDEX identity_recent_failures ON identity_audit(at,device) WHERE success=0',
  ])
    await sql.raw(statement).execute(db)
}
