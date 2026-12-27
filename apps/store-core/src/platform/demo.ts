import type { Offer } from '@dinehalo/pricing'
import type { StoreId, TableId } from '@dinehalo/domain-primitives'
import type { Tx } from './schema.ts'
const offers: Offer[] = [
  {
    code: 'C12',
    zh: '左宗鸡午餐套餐',
    en: "General Tso's Chicken Lunch Special",
    base: 1295,
    revision: 1,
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
        zh: '主食',
        defaultId: 'white',
        options: [
          { id: 'white', zh: '白饭', en: 'White Rice', extra: 0 },
          { id: 'fried', zh: '炒饭', en: 'Fried Rice', extra: 150 },
        ],
      },
    ],
  },
  { code: 'A01', zh: '素春卷', en: 'Vegetable Spring Rolls', base: 495, revision: 1, groups: [] },
  { code: 'A02', zh: '鲜虾烧卖', en: 'Shrimp Shumai', base: 695, revision: 1, groups: [] },
  { code: 'D18', zh: '宫保鸡丁', en: 'Kung Pao Chicken', base: 1595, revision: 1, groups: [] },
  { code: 'N02', zh: '牛肉炒面', en: 'Beef Chow Mein', base: 1395, revision: 1, groups: [] },
  { code: 'T01', zh: '茉莉花茶', en: 'Jasmine Tea', base: 250, revision: 1, groups: [] },
]
export async function seedDemo(tx: Tx) {
  if (await tx.selectFrom('stores').select('id').executeTakeFirst()) return
  await tx
    .insertInto('stores')
    .values({
      id: 'pine' as StoreId,
      zh: '松庭小馆',
      en: 'Pine Garden',
      zone: 'America/New_York',
      cutoff: 4,
      tax_bps: 0,
    })
    .execute()
  await tx
    .insertInto('tables')
    .values([2, 2, 4, 4, 4, 6, 6, 8].map((seats, i) => ({ id: ('A0' + (i + 1)) as TableId, seats })))
    .execute()
  await tx
    .insertInto('menu')
    .values(offers.map((offer) => ({ code: offer.code, offer: JSON.stringify(offer) })))
    .execute()
}
