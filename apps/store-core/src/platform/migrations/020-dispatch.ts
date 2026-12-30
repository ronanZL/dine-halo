import { sql, type Kysely } from 'kysely'
export async function up(db: Kysely<unknown>) {
  for (const statement of [
    // Include orders fired while the store ran 019. Preserve existing decisions.
    `INSERT INTO kitchen_legacy(task_id)
      SELECT t.id FROM tasks t JOIN orders o ON o.id=t.order_id
      LEFT JOIN pickups p ON p.order_id=o.id
      WHERE o.status NOT IN ('paid','cancelled')
         OR (o.status='paid' AND p.queued IS NOT NULL AND p.collected IS NULL)
      ON CONFLICT(task_id) DO NOTHING`,
    `CREATE TABLE kitchen_config(id INTEGER PRIMARY KEY CHECK(id=1),version INTEGER NOT NULL,body TEXT NOT NULL CHECK(json_valid(body))) STRICT`,
    `CREATE TABLE kitchen_work(
 id TEXT PRIMARY KEY,task_id TEXT NOT NULL REFERENCES tasks,order_id TEXT NOT NULL REFERENCES orders,portion_id TEXT NOT NULL REFERENCES portions,
 component TEXT NOT NULL,station TEXT NOT NULL,version INTEGER NOT NULL,
 progress TEXT NOT NULL CHECK(progress IN ('pending','unknown','started','completed','stopped')),
 active INTEGER NOT NULL CHECK(active IN (0,1)),notice TEXT CHECK(notice IN ('change','void')),ack INTEGER NOT NULL CHECK(ack IN(0,1)),
 checked INTEGER NOT NULL CHECK(checked IN(0,1)),fired INTEGER NOT NULL,body TEXT NOT NULL CHECK(json_valid(body)),previous TEXT CHECK(previous IS NULL OR json_valid(previous))) STRICT`,
    'CREATE INDEX work_order ON kitchen_work(order_id,active)',
    'CREATE INDEX work_task ON kitchen_work(task_id)',
    `CREATE TABLE kitchen_jobs(
 id TEXT PRIMARY KEY,work_id TEXT REFERENCES kitchen_work,kind TEXT NOT NULL CHECK(kind IN ('production','change','receipt','test')),
 printer TEXT NOT NULL,body TEXT NOT NULL CHECK(json_valid(body)),status TEXT NOT NULL CHECK(status IN ('pending','sending','unsent','unknown','submitted','stopped','expired','resolved','manual')),
 created INTEGER NOT NULL,first_failure INTEGER,slot INTEGER NOT NULL DEFAULT 0,
 original TEXT REFERENCES kitchen_jobs,detail TEXT NOT NULL DEFAULT '',version INTEGER NOT NULL DEFAULT 1) STRICT`,
    'CREATE INDEX kitchen_queue ON kitchen_jobs(status,created)',
    'CREATE INDEX kitchen_origin ON kitchen_jobs(work_id,printer)',
    `CREATE TABLE kitchen_attempts(seq INTEGER PRIMARY KEY,job_id TEXT NOT NULL REFERENCES kitchen_jobs,at INTEGER NOT NULL,event TEXT NOT NULL,detail TEXT NOT NULL) STRICT`,
    `CREATE TABLE kitchen_handoffs(order_id TEXT PRIMARY KEY REFERENCES orders,at INTEGER NOT NULL,actor TEXT NOT NULL,device TEXT NOT NULL) STRICT`,
    `CREATE TABLE kitchen_carry(day_id TEXT PRIMARY KEY REFERENCES days,at INTEGER NOT NULL,actor TEXT NOT NULL,body TEXT NOT NULL CHECK(json_valid(body))) STRICT`,
    `CREATE TABLE kitchen_events(seq INTEGER PRIMARY KEY,at INTEGER NOT NULL,actor TEXT NOT NULL,device TEXT NOT NULL,command_id TEXT NOT NULL UNIQUE,action TEXT NOT NULL,target TEXT NOT NULL,detail TEXT NOT NULL) STRICT`,
  ])
    await sql.raw(statement).execute(db)
}
