import { createHash } from 'node:crypto'
import Database from 'better-sqlite3'
import { Migrator } from 'kysely/migration'
import { Kysely, SqliteDialect } from 'kysely'
import { up } from '../src/platform/migrations/001-local.ts'
import { cents } from '@dinehalo/domain-primitives'
import type { Offer, PriceSnapshot } from '@dinehalo/pricing'

// Pin the old schema and data. Do not initialize with the current migrator or demo seed.
const offer: Offer = {
  code: 'C12',
  revision: 1,
  zh: '左宗鸡午餐套餐',
  en: "General Tso's Chicken Lunch Special",
  base: 1295,
  groups: [
    {
      id: 'soup',
      zh: '汤品',
      options: [
        { id: 'egg', zh: '蛋花汤', en: 'Egg Drop Soup', extra: 0 },
        { id: 'hot', zh: '酸辣汤', en: 'Hot & Sour Soup', extra: 0 },
        { id: 'wonton', zh: '云吞汤', en: 'Wonton Soup', extra: 0 },
      ],
    },
    {
      id: 'rice',
      defaultId: 'white',
      zh: '主食',
      options: [
        { id: 'white', zh: '白饭', en: 'White Rice', extra: 0 },
        { id: 'fried', zh: '炒饭', en: 'Fried Rice', extra: 150 },
      ],
    },
  ],
}
const snapshot: PriceSnapshot = {
  code: 'C12',
  revision: 1,
  zh: offer.zh,
  en: offer.en,
  base: 1295,
  choices: [
    { id: 'egg', zh: '蛋花汤', en: 'Egg Drop Soup', extra: 0, group: 'soup' },
    { id: 'white', zh: '白饭', en: 'White Rice', extra: 0, group: 'rice' },
  ],
  extra: cents(0),
  subtotal: cents(1295),
  taxBps: 0,
  tax: cents(0),
  currency: 'USD',
  total: cents(1295),
}
const at = '2026-12-20T18:00:00.000Z'
export const oldSend = {
  commandId: 'send1',
  terminal: 'POS-01',
  kind: 'send',
  dayId: 'd1',
  orderId: 'o1',
  version: 2,
} as const
export const oldReceipt = { entityId: 'o1', version: 3, checkId: 'check1' }
export const oldReport = {
  orders: 1,
  subtotal: 1295,
  tax: 0,
  due: 1295,
  tendered: 1500,
  change: 205,
  net: 1295,
}
export async function makeM1(path: string, menu: 'same' | 'new' | 'inconsistent') {
  const sqlite = new Database(path)
  const db = new Kysely<unknown>({ dialect: new SqliteDialect({ database: sqlite }) })
  try {
    const migrator = new Migrator({
      db,
      disableTransactions: true,
      provider: {
        async getMigrations() {
          return { '001_local': { up } }
        },
      },
    })
    const { error } = await migrator.migrateToLatest()
    if (error) throw error
    sqlite.exec(`
      INSERT INTO stores VALUES('pine','松庭小馆','Pine Garden','America/New_York',4,0);
      INSERT INTO tables VALUES('A03',4);
      INSERT INTO menu VALUES('T01','{"code":"T01","revision":1,"zh":"茉莉花茶","en":"Jasmine Tea","base":250,"groups":[]}');
      INSERT INTO days VALUES('d2','2026-12-21','2026-12-21T18:00:00Z',NULL,NULL);
      INSERT INTO sessions VALUES('s2','d2','2026-12-21T18:00:00Z',NULL);
      INSERT INTO assignments VALUES('s2','A03',NULL);
      INSERT INTO orders VALUES('o2','s2',2,'draft','2026-12-21T18:00:00Z');
      INSERT INTO items VALUES('i2','o2','C12');
    `)
    sqlite
      .prepare('INSERT INTO menu VALUES(?,?)')
      .run(
        'C12',
        JSON.stringify(
          menu === 'same' ? offer : { ...offer, revision: menu === 'new' ? 2 : 1, base: 1395 },
        ),
      )
    sqlite
      .prepare('INSERT INTO days VALUES(?,?,?,?,?)')
      .run('d1', '2026-12-20', at, at, JSON.stringify(oldReport))
    sqlite.prepare("INSERT INTO sessions VALUES('s1','d1',?,?)").run(at, at)
    sqlite.prepare("INSERT INTO assignments VALUES('s1','A03',?)").run(at)
    sqlite.prepare("INSERT INTO orders VALUES('o1','s1',4,'paid',?)").run(at)
    sqlite.exec(
      "INSERT INTO items VALUES('i1','o1','C12'); INSERT INTO checks VALUES('check1','o1',1295,'paid')",
    )
    for (const n of [1, 2])
      sqlite
        .prepare('INSERT INTO portions VALUES(?,?,?,1295,0)')
        .run('p' + n, 'i' + n, JSON.stringify(snapshot))
    sqlite
      .prepare(
        "INSERT INTO payments(id,check_id,method,tendered,change,paid,at) VALUES('pay1','check1','cash',1500,205,1295,?)",
      )
      .run(at)
    sqlite.prepare('INSERT INTO commands VALUES(?,?,?)').run(
      oldSend.commandId,
      createHash('sha256')
        .update(JSON.stringify(oldSend, Object.keys(oldSend).sort()))
        .digest('hex'),
      JSON.stringify(oldReceipt),
    )
    sqlite.prepare("INSERT INTO tasks VALUES('task1','o1','p1','send1',?,'pending')").run(at)
  } finally {
    await db.destroy()
  }
}
