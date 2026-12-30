import { sql, type Kysely } from 'kysely'
export async function up(db: Kysely<unknown>) {
  await sql`CREATE TABLE m7_config(key TEXT PRIMARY KEY,value TEXT NOT NULL)`.execute(db)
  await sql`CREATE TABLE m7_ops(id TEXT PRIMARY KEY REFERENCES commands(id),body TEXT NOT NULL CHECK(json_valid(body) AND json_extract(body,'$.id')=id))`.execute(
    db,
  )
  // Index prior receipts without rewriting the original payment, audit or sealed reports.
  await sql`INSERT INTO m7_ops(id,body)
 SELECT a.command_id,json_object('id',a.command_id,'paymentId',a.command_id,'legacy',json('true'),
 'settlementId',p.id,'action','charge','dayId',a.day_id,'actor',a.actor,'terminal',a.terminal,
 'at',p.at,'method','cash','deviceId','','status','succeeded','scenario','success','tip',0,
 'amount',p.paid,'change',p.change,'tendered',p.tendered,'orderIds',json_array(c.order_id),
 'shares',json_array(json_object('billId',p.check_id,'principal',p.paid)),'planId',p.check_id,'quote','')
 FROM payments p JOIN checks c ON p.check_id=c.id
 JOIN audit a ON a.kind='cash' AND a.outcome='success' AND json_extract(a.detail,'$.paymentId')=p.id
 JOIN commands x ON x.id=a.command_id AND x.result IS NOT NULL`.execute(db)
  await sql`INSERT INTO m7_ops(id,body)
 SELECT s.command_id,json_object('id',s.command_id,'paymentId',s.command_id,'legacy',json('true'),
 'settlementId',s.id,'action','charge','dayId',s.day_id,'actor',s.actor,'terminal',s.terminal,
 'at',s.at,'method','cash','deviceId','','status','succeeded','scenario','success','tip',0,
 'amount',s.paid,'change',s.change,'tendered',s.tendered,'orderIds',
 (SELECT json_group_array(DISTINCT l.order_id) FROM paid_lines l JOIN paid_bills b ON b.bill_id=l.bill_id WHERE b.settlement_id=s.id),
 'shares',(SELECT json_group_array(json_object('billId',b.bill_id,'principal',json_extract(b.detail,'$.total')))
 FROM paid_bills b WHERE b.settlement_id=s.id),'planId',s.plan_id,'quote','') FROM settlements s`.execute(
    db,
  )
  await sql`CREATE INDEX m7_pending ON m7_ops(json_extract(body,'$.status')) WHERE json_extract(body,'$.status') in ('queued','pending')`.execute(
    db,
  )
}
