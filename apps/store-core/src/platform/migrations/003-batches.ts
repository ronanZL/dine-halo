import { sql, type Kysely } from 'kysely'

export async function up(db: Kysely<unknown>) {
  await sql`CREATE TABLE kitchen_batches(
    command_id TEXT PRIMARY KEY REFERENCES commands,
    order_id TEXT NOT NULL REFERENCES orders,
    batch_no INTEGER NOT NULL CHECK(batch_no>0),
    created TEXT NOT NULL, UNIQUE(order_id,batch_no)) STRICT`.execute(db)
  // Prior versions sent at most once. Preserve original IDs and never debit past sales.
  await sql`INSERT INTO kitchen_batches SELECT command_id,order_id,1,min(created)
    FROM tasks GROUP BY command_id,order_id`.execute(db)
  await sql`ALTER TABLE tasks ADD COLUMN snapshot TEXT CHECK(snapshot IS NULL OR json_valid(snapshot))`.execute(
    db,
  )
  await sql`ALTER TABLE tasks ADD COLUMN seat_no INTEGER CHECK(seat_no>0)`.execute(db)
  await sql`UPDATE tasks SET (snapshot,seat_no)=(SELECT snapshot,seat_no FROM portions WHERE id=tasks.portion_id)`.execute(
    db,
  )
  await sql`CREATE TABLE stock_pools(id TEXT PRIMARY KEY, remaining INTEGER NOT NULL CHECK(remaining>=0)) STRICT`.execute(
    db,
  )
  await sql`CREATE TABLE stock_links(code TEXT PRIMARY KEY REFERENCES menu, pool_id TEXT NOT NULL REFERENCES stock_pools) STRICT`.execute(
    db,
  )
  await sql`CREATE TABLE stock_debits(
    portion_id TEXT PRIMARY KEY REFERENCES portions,
    pool_id TEXT NOT NULL REFERENCES stock_pools,
    command_id TEXT NOT NULL REFERENCES kitchen_batches) STRICT`.execute(db)
}
