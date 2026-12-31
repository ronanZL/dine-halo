import { sql, type Kysely } from 'kysely'

export const downSQL =
  'DROP TRIGGER IF EXISTS m9_fee; DROP TRIGGER IF EXISTS m9_emit; DROP TABLE IF EXISTS m9_events; DROP TABLE IF EXISTS m9_store; DROP TABLE IF EXISTS m9_inbox; DROP TABLE IF EXISTS m9_audit;'
export async function up(db: Kysely<unknown>) {
  await sql`CREATE TABLE m9_store(id INTEGER PRIMARY KEY CHECK(id=1),bound TEXT,ack INTEGER DEFAULT 0,active INTEGER DEFAULT 0,revision INTEGER DEFAULT 0) STRICT`.execute(
    db,
  )
  await sql`INSERT INTO m9_store(id) VALUES(1)`.execute(db)
  await sql`CREATE TABLE m9_inbox(id TEXT PRIMARY KEY,digest TEXT NOT NULL,received TEXT NOT NULL,orderId TEXT,pickup INTEGER) STRICT`.execute(
    db,
  )
  await sql`CREATE TABLE m9_audit(seq INTEGER PRIMARY KEY,request TEXT NOT NULL,actor TEXT NOT NULL,terminal TEXT NOT NULL,action TEXT NOT NULL,target TEXT NOT NULL,at TEXT NOT NULL,result TEXT NOT NULL) STRICT`.execute(
    db,
  )
  await sql`CREATE TABLE m9_events(seq INTEGER PRIMARY KEY,id TEXT UNIQUE NOT NULL,day TEXT,kind TEXT NOT NULL,at TEXT NOT NULL,net INTEGER NOT NULL) STRICT`.execute(
    db,
  )
  await sql`CREATE TRIGGER m9_fee AFTER INSERT ON m10_log WHEN NEW.action='delivered' AND json_extract(NEW.detail,'$.feeDay')!='' BEGIN
INSERT INTO m9_events(id,day,kind,at,net) SELECT 'fee:'||NEW.id,json_extract(NEW.detail,'$.feeDay'),'deliveryFee',NEW.at,fee FROM m10_delivery WHERE receipt=NEW.id;
END`.execute(db)
  await sql`CREATE TRIGGER m9_emit AFTER INSERT ON audit WHEN NEW.outcome='success' BEGIN
 INSERT INTO m9_events(id,day,kind,at,net) VALUES(
 NEW.command_id||':'||NEW.seq,NEW.day_id,NEW.kind,NEW.at,
 CASE WHEN NOT json_valid(NEW.detail) THEN 0
 WHEN NEW.kind IN ('takePayment','adjustPayment') AND (json_extract(NEW.detail,'$.decision')='apply' OR EXISTS(SELECT 1 FROM m7_ops WHERE id=NEW.command_id AND body->>'method'='cash')) THEN
 COALESCE((SELECT json_extract(body,'$.amount') FROM m7_ops WHERE id=NEW.command_id AND json_extract(body,'$.status')='succeeded'),0)
 WHEN NEW.kind IN ('cash','payBills') THEN COALESCE(json_extract(NEW.detail,'$.paid'),json_extract(NEW.detail,'$.tendered')-json_extract(NEW.detail,'$.change'),0)
 ELSE 0 END);
 END`.execute(db)
}
