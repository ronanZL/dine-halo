// Isolated child process exits after writing the real send use case, before COMMIT.
import { initialize } from '../src/platform/database.ts'
import { dispatch } from '../src/dispatch.ts'
import type { Command } from '@dinehalo/contracts'
const db = await initialize(process.argv[2]!)
const command: Command = JSON.parse(process.argv[3]!)
await db.transaction().execute(async (tx) => {
  await tx
    .insertInto('commands')
    .values({ id: command.commandId, fingerprint: 'uncommitted', result: null })
    .execute()
  await dispatch(tx, command, new Date().toISOString(), 'relaxed')
  const tasks = await tx.selectFrom('tasks').select('id').execute()
  if (tasks.length === 1) process.exit(86)
})
throw Error('Expected interruption before commit')
