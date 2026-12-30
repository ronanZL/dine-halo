import Database from 'better-sqlite3'
import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

// Keep this transaction separate from the business database so read-only
// diagnostics and backups still work. The OS releases the lock on process exit.
// Never unlink the lock database: another worker could already own its handle.
export function acquireStoreInstance(path: string): () => void {
  const dir = dirname(path)
  mkdirSync(dir, { recursive: true })
  const canonical = existsSync(path)
    ? realpathSync.native(path)
    : join(realpathSync.native(dir), basename(path))
  const lock = new Database(canonical + '.host-lock.sqlite', { timeout: 0 })
  try {
    lock.exec('BEGIN EXCLUSIVE')
  } catch (error) {
    lock.close()
    if (error instanceof Database.SqliteError && error.code === 'SQLITE_BUSY')
      throw Error('Store Core already running for this database', { cause: error })
    throw error
  }
  return () => lock.close()
}
