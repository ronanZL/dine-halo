import { sql, type Kysely } from 'kysely'
export async function up(db: Kysely<unknown>) {
  await sql`CREATE TABLE m10_inbox(key TEXT PRIMARY KEY,platform TEXT NOT NULL,ref TEXT NOT NULL,total INTEGER NOT NULL,proof TEXT NOT NULL,status TEXT NOT NULL,orderId TEXT UNIQUE REFERENCES orders, paymentId TEXT UNIQUE REFERENCES payments, principal INTEGER,dayId TEXT, fee INTEGER NOT NULL DEFAULT 0, fingerprint TEXT, UNIQUE(platform,ref)) STRICT`.execute(
    db,
  )
  await sql`CREATE TABLE m10_delivery(orderId TEXT PRIMARY KEY REFERENCES orders,address TEXT NOT NULL,zip TEXT NOT NULL,fee INTEGER NOT NULL,state TEXT NOT NULL,driver TEXT,version INTEGER NOT NULL,receipt TEXT) STRICT`.execute(
    db,
  )
  await sql`CREATE TABLE m10_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT`.execute(db)
  await sql`CREATE TABLE m10_log(seq INTEGER PRIMARY KEY,id TEXT NOT NULL,requestId TEXT NOT NULL,actor TEXT NOT NULL,terminal TEXT NOT NULL,action TEXT NOT NULL,target TEXT NOT NULL,at TEXT NOT NULL,detail TEXT NOT NULL) STRICT`.execute(
    db,
  )
  await sql`CREATE TABLE m10_ack(id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,body TEXT NOT NULL) STRICT`.execute(
    db,
  )
}
export const downSQL =
  'DROP TABLE IF EXISTS m10_ack;DROP TABLE IF EXISTS m10_log;DROP TABLE IF EXISTS m10_settings;DROP TABLE IF EXISTS m10_delivery;DROP TABLE IF EXISTS m10_inbox;'
