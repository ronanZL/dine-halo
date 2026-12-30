import { createServer } from '../src/server.ts'

// Run a real Store Core in a child so the parent can simulate abrupt host exit
// without interfering with Vitest or the developer's running store.
const dbPath = process.argv[2]
if (!dbPath || !process.send) throw Error('Missing isolated host fixture')
const app = await createServer({ dbPath, store: true })
process.send(await app.listen({ host: '127.0.0.1', port: 0 }))
