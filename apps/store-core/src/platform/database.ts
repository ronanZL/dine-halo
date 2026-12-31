import * as online from './migrations/027-online.ts'
import * as policy from './migrations/026-shift-policy.ts'
import * as shifts from './migrations/022-shifts.ts'
import * as sources from './migrations/023-sources.ts'
import * as cloud from './migrations/024-cloud.ts'
import * as ops from './migrations/025-ops.ts'
import * as payments from './migrations/021-payments.ts'
import * as dispatch from './migrations/020-dispatch.ts'
import * as kitchen from './migrations/019-kitchen.ts'
import * as identity from './migrations/018-identity.ts'
import * as settlements from './migrations/017-settlements.ts'
import * as splits from './migrations/016-splits.ts'
import * as groups from './migrations/015-groups.ts'
import * as service from './migrations/014-service.ts'
import * as floor from './migrations/013-floor.ts'
import * as foundation from './migrations/012-foundation.ts'
import * as quality from './migrations/011-quality.ts'
import Database from 'better-sqlite3'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { Kysely, SqliteDialect } from 'kysely'
import { Migrator } from 'kysely/migration'
import type { Schema } from './schema.ts'
import * as local from './migrations/001-local.ts'
import * as portions from './migrations/002-portions.ts'
import * as batches from './migrations/003-batches.ts'
import * as adjustments from './migrations/004-adjustments.ts'
import * as settings from './migrations/010-settings.ts'
import * as contacts from './migrations/009-contacts.ts'
import * as pickup from './migrations/008-pickup.ts'
import * as quick from './migrations/007-quick.ts'
import * as menu from './migrations/006-menu.ts'
import * as holds from './migrations/005-holds.ts'
import { seedDemo } from './demo.ts'
export async function initialize(path: string, identityOnly = false) {
  mkdirSync(dirname(path), { recursive: true })
  const sqlite = new Database(path)
  try {
    sqlite.pragma('journal_mode=WAL')
    sqlite.pragma('foreign_keys=ON')
    sqlite.pragma('synchronous=FULL')
    const db = new Kysely<Schema>({ dialect: new SqliteDialect({ database: sqlite }) })
    const migrator = new Migrator({
      db,
      disableTransactions: true,
      provider: {
        async getMigrations() {
          return {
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
            '018_identity': identity,
            '019_kitchen': kitchen,
            '020_dispatch': dispatch,
            '021_payments': payments,
            '022_shifts': shifts,
            '023_sources': sources,
            '024_cloud': cloud,
            '025_ops': ops,
            '026_shift_policy': policy,
            '027_online': online,
          }
        },
      },
    })
    // The SQLite adapter does not wrap DDL. Own the single connection until
    // both the schema changes and Kysely's migration record are durable.
    sqlite.exec('BEGIN IMMEDIATE')
    const { error } = await migrator.migrateToLatest()
    if (error) throw error
    sqlite.exec('COMMIT')
    if (!identityOnly) {
      await db.transaction().execute(async (tx) => {
        if (await tx.selectFrom('identity_config').select('id').executeTakeFirst())
          throw Error('Cannot open an identity database in demo mode')
        await seedDemo(tx)
      })
    }
    return db
  } catch (error) {
    if (sqlite.inTransaction) sqlite.exec('ROLLBACK')
    sqlite.close()
    throw error
  }
}
