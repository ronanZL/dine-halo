import Fastify from 'fastify'
import websocket from '@fastify/websocket'
import { randomUUID } from 'node:crypto'
import {
  ContactSchema,
  type ContactRequest,
  CommandSchema,
  type Command,
  type ApprovalMode,
} from '@dinehalo/contracts'
import { connect } from './platform/client.ts'

export async function createServer(config: {
  dbPath: string
  logPath?: string
  approvalMode?: ApprovalMode
}) {
  const app = Fastify({
    genReqId: () => randomUUID(),
    requestIdHeader: false,
    logger: config.logPath ? { file: config.logPath } : false,
    logController: new Fastify.LogController({ disableRequestLogging: true }),
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false, useDefaults: false } },
  })
  const db = connect(config.dbPath, config.approvalMode)
  try {
    await db.call({ kind: 'health' })
  } catch (error) {
    await db.close()
    throw error
  }
  await app.register(websocket)
  app.addHook('onClose', () => db.close())
  app.addHook('onRequest', async (req, reply) => {
    reply.header('x-request-id', req.id)
  })
  app.setErrorHandler((err, req, reply) => {
    reply.header('cache-control', 'no-store')
    const invalid = err instanceof Error && 'statusCode' in err && Number(err.statusCode) < 500
    req.log.error({ invalid }, 'Request rejected')
    return reply
      .status(invalid ? 400 : 503)
      .send({ ok: false, error: { code: invalid ? 'INVALID' : 'UNAVAILABLE', requestId: req.id } })
  })
  app.get('/api/health', async () => ({ ok: await db.call({ kind: 'health' }) }))
  app.get('/api/settings/history', async (_, reply) => {
    reply.header('cache-control', 'no-store')
    return db.call({ kind: 'archive' })
  })
  app.get('/api/state', async (_, reply) => {
    reply.header('cache-control', 'no-store')
    return db.call({ kind: 'state' })
  })
  app.get('/api/events', { websocket: true }, (socket) => {
    socket.send('refresh')
  })
  app.post<{ Body: ContactRequest }>(
    '/api/contact',
    { schema: { body: ContactSchema } },
    async (req, reply) => {
      reply.header('cache-control', 'no-store')
      const result = await db.call({ kind: 'contact', input: req.body, requestId: req.id })
      if (result.error) reply.code(409)
      return result
    },
  )
  app.post<{ Body: Command }>(
    '/api/commands',
    { schema: { body: CommandSchema } },
    async (req, reply) => {
      const value = await db.call({ kind: 'command', command: req.body, requestId: req.id })
      req.log.info(
        {
          commandId: req.body.commandId,
          kind: req.body.kind,
          outcome: value.ok ? 'success' : value.error.code,
        },
        'Command',
      )
      if (!value.ok) reply.code(value.error.code === 'INTERNAL' ? 500 : 409)
      for (const socket of app.websocketServer.clients)
        if (socket.readyState === 1) socket.send('refresh')
      return value
    },
  )
  return app
}
