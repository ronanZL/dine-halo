import Database from 'better-sqlite3'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { Kysely, SqliteDialect } from 'kysely'
import { Migrator } from 'kysely/migration'
import type { Schema } from './schema.ts'
import * as local from './migrations/001-local.ts'
import { seedDemo } from './demo.ts'
export async function initialize(path: string) {
  mkdirSync(dirname(path), { recursive: true })
  const sqlite = new Database(path)
  try {
    sqlite.pragma('journal_mode=WAL')
    sqlite.pragma('foreign_keys=ON')
    sqlite.pragma('synchronous=FULL')
    const db = new Kysely<Schema>({ dialect: new SqliteDialect({ database: sqlite }) })
    const migrator = new Migrator({
      db,
      provider: {
        async getMigrations() {
          return { '001_local': local }
        },
      },
    })
    const { error } = await migrator.migrateToLatest()
    if (error) throw error
    await db.transaction().execute(seedDemo)
    return db
  } catch (error) {
    sqlite.close()
    throw error
  }
}
