import { mkdirSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
const dir = new URL('../.local/demo/', import.meta.url)
mkdirSync(dir, { recursive: true })
const id = randomUUID()
writeFileSync(new URL('active', dir), id)
console.log('Next demo start uses', id, '(previous databases retained).')
