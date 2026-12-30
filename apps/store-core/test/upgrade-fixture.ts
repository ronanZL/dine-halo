import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { Kysely, SqliteDialect } from 'kysely'
import { Migrator } from 'kysely/migration'
import assert from 'node:assert/strict'
import type { Command } from '@dinehalo/contracts'
import { localMinute } from '@dinehalo/domain-primitives'
import { execute } from '../src/platform/commands.ts'
import { accessContact, initContacts } from '../src/platform/contacts.ts'
import { seedDemo } from '../src/platform/demo.ts'
import { snapshot } from '../src/queries.ts'
import type { Schema, DB } from '../src/platform/schema.ts'
import * as settlements from '../src/platform/migrations/017-settlements.ts'
import * as splits from '../src/platform/migrations/016-splits.ts'
import * as groups from '../src/platform/migrations/015-groups.ts'
import * as service from '../src/platform/migrations/014-service.ts'
import * as floor from '../src/platform/migrations/013-floor.ts'
import * as foundation from '../src/platform/migrations/012-foundation.ts'
import * as quality from '../src/platform/migrations/011-quality.ts'
import * as local from '../src/platform/migrations/001-local.ts'
import * as portions from '../src/platform/migrations/002-portions.ts'
import * as batches from '../src/platform/migrations/003-batches.ts'
import * as adjustments from '../src/platform/migrations/004-adjustments.ts'
import * as settings from '../src/platform/migrations/010-settings.ts'
import * as contacts from '../src/platform/migrations/009-contacts.ts'
import * as pickup from '../src/platform/migrations/008-pickup.ts'
import * as quick from '../src/platform/migrations/007-quick.ts'
import * as menu from '../src/platform/migrations/006-menu.ts'
import * as holds from '../src/platform/migrations/005-holds.ts'

export const phone = '2125550138'
const zone = 'America/New_York'
const base = () => ({ commandId: randomUUID(), terminal: 'POS-01' })
export async function ok(db: DB, command: Command) {
  const response = await execute(db, command, randomUUID(), 'relaxed')
  if (!response.ok) throw Error(response.error.code)
  return response.result
}

export const migrations017 = {
  '001_local': local,
  '002_portions': portions,
  '003_batches': batches,
  '004_adjustments': adjustments,
  '005_holds': holds,
  '006_menu': menu,
  '007_quick': quick,
  '008_pickup': pickup,
  '009_contacts': contacts,
  '010_settings': settings,
  '011_quality': quality,
  '012_foundation': foundation,
  '013_floor': floor,
  '014_service': service,
  '015_groups': groups,
  '016_splits': splits,
  '017_settlements': settlements,
}

// Pin the provider to M4. Future migrations must never run on the source.
async function make017(path: string, sendPickup: boolean) {
  const sqlite = new Database(path)
  const db = new Kysely<Schema>({ dialect: new SqliteDialect({ database: sqlite }) })
  try {
    sqlite.pragma('journal_mode=WAL')
    sqlite.pragma('foreign_keys=ON')
    const { error } = await new Migrator({
      db,
      disableTransactions: true,
      provider: {
        async getMigrations() {
          return migrations017
        },
      },
    }).migrateToLatest()
    if (error) throw error
    await db.transaction().execute(seedDemo)
    await initContacts(db, path)
    const run = (command: Command) => ok(db, command)
    const state = () => db.transaction().execute((tx) => snapshot(tx, 'relaxed'))
    await run({ ...base(), kind: 'clearMode', mode: 'auto', version: (await state()).dining!.version })
    const dayId = (await run({ ...base(), kind: 'openDay' })).entityId
    const orderId = (await run({ ...base(), kind: 'seat', guests: 2, tableId: 'A03', dayId })).entityId
    const ref = { dayId, orderId }
    const add = (version: number, choices: string[]) =>
      run({ ...base(), ...ref, kind: 'add', code: 'C12', revision: 1, version, choices })
    const first = await add(1, ['egg', 'white'])
    const second = await add(2, ['hot', 'fried'])
    const sent = await run({
      ...base(),
      ...ref,
      version: 3,
      kind: 'send',
      portionIds: [first.portionId!, second.portionId!],
    })
    const cash = {
      ...base(),
      ...ref,
      version: 4,
      kind: 'cash',
      checkId: sent.checkId!,
      tendered: 3000,
    } as const
    const receipt = await run(cash)
    assert.equal(receipt.change, 260)
    await run({ ...base(), kind: 'closeDay', dayId })
    assert.partialDeepStrictEqual((await state()).days[0]?.report, {
      orders: 1,
      net: 2740,
      tendered: 3000,
      change: 260,
    })

    // Leave an encrypted, outstanding reservation in a second batch.
    const cutoff = (Number(localMinute(new Date(), zone).slice(11, 13)) + 12) % 24
    sqlite.prepare('UPDATE stores SET cutoff=?').run(cutoff)
    const next = (await run({ ...base(), kind: 'openDay' })).entityId
    const sealed = await accessContact(db, { terminal: 'POS-01', action: 'seal', phone }, randomUUID())
    if (!('token' in sealed) || !sealed.token) throw Error('Cannot seal fixture contact')
    const reservation = await run({
      ...base(),
      kind: 'quick',
      mode: 'toGo',
      dayId: next,
      code: 'D12',
      revision: 1,
      choices: [],
      reservation: {
        name: 'Demo Chen',
        source: 'phone',
        token: sealed.token,
        due: localMinute(new Date(Date.now() + 1200000), zone),
      },
    })
    if (sendPickup)
      await run({
        ...base(),
        kind: 'send',
        dayId: next,
        orderId: reservation.entityId,
        version: 1,
        portionIds: [reservation.portionId!],
      })
    return {
      cash,
      receipt,
      pickupId: reservation.entityId,
      pickupPortion: reservation.portionId!,
      dayId: next,
    }
  } finally {
    await db.destroy()
  }
}

export function legacyRows(path: string) {
  const db = new Database(path, { readonly: true })
  try {
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok')
    assert.deepEqual(db.pragma('foreign_key_check'), [])
    const rows = (table: string) => db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all()
    return Object.fromEntries(
      [
        'days',
        'day_context',
        'orders',
        'portions',
        'checks',
        'payments',
        'payment_allocations',
        'payment_service',
        'check_allocations',
        'stock_pools',
        'stock_debits',
        'task_service',
        'portion_service',
        'commands',
        'audit',
        'tasks',
        'kitchen_tickets',
        'contact_store',
        'contacts',
        'pickups',
      ].map((table) => [table, rows(table)]),
    )
  } finally {
    db.close()
  }
}

export function testDirectory() {
  const root = fileURLToPath(new URL('../../../.local/test/', import.meta.url))
  mkdirSync(root, { recursive: true })
  return mkdtempSync(root + 'm5-upgrade-')
}

export async function fixture(sendPickup = false) {
  const dir = testDirectory()
  const source = dir + '/017.sqlite'
  const path = dir + '/copy.sqlite'
  const input = await make017(source, sendPickup)
  const db = new Database(source, { readonly: true })
  try {
    assert.equal(db.prepare('SELECT max(name) FROM kysely_migration').pluck().get(), '017_settlements')
    await db.backup(path)
  } finally {
    db.close()
  }
  return { ...input, source, path }
}
