import { sql, type Kysely } from 'kysely'

export async function up(db: Kysely<unknown>) {
  for (const statement of [
    `CREATE TABLE service_policy(
      id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL CHECK(version>0),
      handoff TEXT NOT NULL CHECK(handoff IN ('direct','receiver','manager')),
      assistance TEXT NOT NULL CHECK(assistance IN ('open','owner','approval')),
      credit TEXT NOT NULL CHECK(credit IN ('item','original','last'))) STRICT`,
    "INSERT INTO service_policy VALUES(1,1,'direct','open','item')",
    `CREATE TABLE service_origins(session_id TEXT PRIMARY KEY REFERENCES dining_sessions, server TEXT) STRICT`,
    'INSERT INTO service_origins SELECT session_id,server FROM dining_sessions',
    `CREATE TABLE portion_service(portion_id TEXT PRIMARY KEY REFERENCES portions,
       table_id TEXT REFERENCES tables, entered_by TEXT, credited_to TEXT) STRICT`,
    `CREATE TABLE payment_service(payment_id TEXT PRIMARY KEY REFERENCES payments,
       table_id TEXT REFERENCES tables, collected_by TEXT) STRICT`,
    `CREATE TABLE task_service(task_id TEXT PRIMARY KEY REFERENCES tasks, table_id TEXT REFERENCES tables) STRICT`,
    `CREATE TABLE ticket_service(command_id TEXT PRIMARY KEY REFERENCES kitchen_tickets, table_id TEXT REFERENCES tables) STRICT`,
    // Pre-014 has no transfers or handoffs. Only carry forward unambiguous locations.
    `CREATE TEMP VIEW old_locations AS SELECT o.id AS order_id,d.server,
      CASE WHEN count(DISTINCT a.table_id)=1 THEN min(a.table_id) END AS table_id
      FROM orders o JOIN dining_sessions d ON d.session_id=o.session_id
      JOIN assignments a ON a.session_id=o.session_id GROUP BY o.id`,
    // Scan the audit log once. A missing or ambiguous actor remains unknown.
    `CREATE TEMP TABLE service_actors AS
      SELECT kind,entity_id,json_extract(iif(json_valid(detail),detail,'{}'),
        CASE kind WHEN 'add' THEN '$.portionId' ELSE '$.paymentId' END) AS ref,
        CASE WHEN count(DISTINCT actor)=1 THEN min(actor) END AS actor
      FROM audit WHERE outcome='success' AND kind IN ('add','cash')
      GROUP BY kind,entity_id,ref`,
    'CREATE INDEX temp.service_actor_ref ON service_actors(kind,entity_id,ref)',
    `INSERT INTO portion_service
      SELECT p.id,l.table_id,a.actor,l.server
      FROM portions p JOIN items i ON i.id=p.item_id JOIN old_locations l ON l.order_id=i.order_id
      LEFT JOIN service_actors a ON a.kind='add' AND a.entity_id=i.order_id AND a.ref=p.id`,
    `INSERT INTO payment_service
      SELECT p.id,l.table_id,a.actor
      FROM payments p JOIN checks c ON c.id=p.check_id LEFT JOIN old_locations l ON l.order_id=c.order_id
      LEFT JOIN service_actors a ON a.kind='cash' AND a.entity_id=c.order_id AND a.ref=p.id`,
    'DROP TABLE temp.service_actors',
    `INSERT INTO task_service SELECT t.id,l.table_id FROM tasks t JOIN old_locations l ON l.order_id=t.order_id`,
    `INSERT INTO ticket_service SELECT k.command_id,t.table_id FROM kitchen_tickets k JOIN task_service t ON t.task_id=k.task_id`,
    'DROP VIEW temp.old_locations',
  ])
    await sql.raw(statement).execute(db)
}
