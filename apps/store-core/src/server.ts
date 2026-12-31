import Fastify, { type FastifyRequest } from 'fastify'
import type { StoreJob } from './platform/store.ts'
import websocket from '@fastify/websocket'
import { createHash, randomUUID } from 'node:crypto'
import {
  ContactSchema,
  type ContactRequest,
  CommandSchema,
  type Command,
  type ApprovalMode,
  IdentitySchema,
  type IdentityInput,
} from '@dinehalo/contracts'
import { connect } from './platform/client.ts'
import { startPrinting } from './platform/printing.ts'
import { sendTicket } from './modules/kitchen/index.ts'
import { pairingSeconds } from './modules/sessions/index.ts'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

// Only build-generated names become file paths, never HTTP input.
async function terminalFiles(root: string, reload: boolean) {
  const readIndex = () => readFile(join(root, 'index.html'), 'utf8')
  async function snapshot(index: string) {
    const assets = new Map<string, Buffer>()
    for (const [, name] of index.matchAll(/(?:src|href)="\/assets\/([\w-]+\.(?:js|css))"/g)) {
      if (name) {
        const bytes = await readFile(join(root, 'assets', name))
        if (reload && !bytes.length) throw Error('Empty terminal asset')
        assets.set(name, bytes)
      }
    }
    if (![...assets.keys()].some((name) => name.endsWith('.js'))) throw Error('Missing terminal build')
    return { index, assets }
  }
  let current = await snapshot(await readIndex())
  let previous: Map<string, Buffer> | undefined
  let pending: Promise<void> | undefined
  async function refresh() {
    try {
      const index = await readIndex()
      if (index === current.index || !index.trimEnd().endsWith('</html>')) return
      const next = await snapshot(index)
      // Keep in-flight asset requests working across a build switch.
      previous = current.assets
      current = next
    } catch {
      // The build directory may be absent or incomplete. Retry on the next page request.
    } finally {
      pending = undefined
    }
  }
  return {
    async index() {
      if (reload) await (pending ??= refresh())
      return current.index
    },
    asset: (name: string) => current.assets.get(name) ?? previous?.get(name),
  }
}

export async function createServer(config: {
  dbPath: string
  logPath?: string
  approvalMode?: ApprovalMode
  identityOnly?: boolean
  store?: boolean
  simulation?: boolean
  webRoot?: string | undefined
  tls?: { authority: string; cert: Buffer; key: Buffer }
}) {
  if (config.store && config.identityOnly) throw Error('Conflicting store modes')
  if (config.simulation && (!config.store || config.tls))
    throw Error('Simulation requires a local store')
  const web =
    config.store && config.webRoot
      ? await terminalFiles(config.webRoot, config.simulation === true)
      : undefined
  const tls = config.tls
  if (tls && !config.store) throw Error('TLS requires store mode')
  const app = Fastify({
    ...(tls ? { https: { cert: tls.cert, key: tls.key } } : {}),
    genReqId: () => randomUUID(),
    requestIdHeader: false,
    logger: config.logPath ? { file: config.logPath } : false,
    logController: new Fastify.LogController({ disableRequestLogging: true }),
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false, useDefaults: false } },
  })
  const db = connect(
    config.dbPath,
    config.approvalMode,
    config.identityOnly,
    config.store,
    config.simulation,
  )
  try {
    await db.call({ kind: 'health' })
  } catch (error) {
    await db.close()
    throw error
  }
  await app.register(websocket)
  function printer() {
    return config.store
      ? startPrinting(
          () => db.call({ kind: 'claimPrint' }),
          config.simulation
            ? async () => ({ outcome: 'submitted', detail: 'M7 simulation' })
            : sendTicket,
          (id, outcome, detail) => db.call({ kind: 'finishPrint', id, outcome, detail }),
        )
      : undefined
  }
  let stop = printer()
  app.addHook('onClose', async () => {
    await stopChannel?.()
    await stop?.()
    await db.close()
  })
  let stopChannel: (() => Promise<void>) | undefined
  app.addHook('onRequest', async (req, reply) => {
    reply.header('x-request-id', req.id)
    // Demo identities are valid only on the local development listener.
    const peer = req.raw.socket?.remoteAddress
    if (config.identityOnly || config.store) {
      reply.header('cache-control', 'no-store')
      const host = req.headers.host
      if (
        !host ||
        (tls ? host !== tls.authority : !/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host)) ||
        (req.headers.origin && req.headers.origin !== (tls ? 'https://' : 'http://') + host) ||
        (config.identityOnly && req.url !== '/api/identity' && req.url !== '/api/health')
      )
        return reply.code(403).send({ ok: false, error: 'FORBIDDEN' })
    }
    if (!tls && peer !== '127.0.0.1' && peer !== '::1' && peer !== '::ffff:127.0.0.1') {
      return reply.code(403).send({ ok: false, error: { code: 'FORBIDDEN', requestId: req.id } })
    }
  })
  app.setErrorHandler((err, req, reply) => {
    reply.header('cache-control', 'no-store')
    const invalid = err instanceof Error && 'statusCode' in err && Number(err.statusCode) < 500
    req.log.error({ invalid }, 'Request rejected')
    if (config.identityOnly || req.url === '/api/identity')
      return reply
        .code(invalid ? 400 : 503)
        .send({ ok: false, error: invalid ? 'INVALID' : 'UNAVAILABLE' })
    return reply
      .status(invalid ? 400 : 503)
      .send({ ok: false, error: { code: invalid ? 'INVALID' : 'UNAVAILABLE', requestId: req.id } })
  })
  if (web) {
    app.get('/', async (req, reply) => {
      if (req.url !== '/?store=1') return reply.redirect('/?store=1')
      return reply
        .header(
          'content-security-policy',
          "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
        )
        .type('text/html; charset=utf-8')
        .send(await web.index())
    })
    app.get<{ Params: { name: string } }>('/assets/:name', async (req, reply) => {
      const name = req.params.name
      const content = web.asset(name)
      if (!content) return reply.code(404).send()
      return reply
        .header('x-content-type-options', 'nosniff')
        .type(name.endsWith('.js') ? 'text/javascript' : 'text/css')
        .send(content)
    })
  }
  app.get('/api/health', async () => ({ ok: await db.call({ kind: 'health' }) }))
  if (config.identityOnly || config.store) {
    // Browser cookies ignore TCP ports. Isolate stores sharing the loopback host.
    const cookieName = 'dh_' + createHash('sha256').update(config.dbPath).digest('hex').slice(0, 16)
    const credentials = (req: FastifyRequest) => ({
      device:
        req.headers.cookie
          ?.split(';')
          .map((pair) => pair.trim())
          .find((pair) => pair.startsWith(cookieName + '='))
          ?.slice(cookieName.length + 1) ?? '',
      token: req.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1] ?? '',
    })
    type Login = { employeeId: string; device: string }
    const subscribers = new Set<(notify: boolean, login?: Login) => Promise<void>>()
    const refresh = async (notify: boolean, login?: Login) =>
      Promise.all([...subscribers].map((check) => check(notify, login)))
    if (config.simulation) {
      // One operation at a time, including recovery on startup. Never enqueue
      // another poll until the last response has arrived.
      let closed = false
      let timer: ReturnType<typeof setTimeout>
      let running: Promise<void>
      async function poll() {
        let delay = 500
        try {
          if (await db.call({ kind: 'pollChannel' })) {
            delay = 50
            await refresh(true)
          }
        } catch {
          app.log.error('Simulated payment reconciliation interrupted')
          delay = 3000
        } finally {
          if (!closed)
            timer = setTimeout(() => {
              running = poll()
            }, delay).unref()
        }
      }
      running = poll()
      stopChannel = async () => {
        closed = true
        clearTimeout(timer)
        await running
      }
    }
    app.post<{ Body: IdentityInput }>(
      '/api/identity',
      {
        preValidation: async (req, reply) => {
          if (
            tls &&
            ['setup', 'recover'].includes(req.body?.action) &&
            (!req.raw.socket.localAddress ||
              req.raw.socket.remoteAddress !== req.raw.socket.localAddress)
          )
            return reply.code(403).send({ ok: false, error: 'FORBIDDEN' })
          if (req.body?.v !== 1) return reply.code(409).send({ ok: false, error: 'UPGRADE_REQUIRED' })
        },
        schema: { body: IdentitySchema },
      },
      async (req, reply) => {
        const { device, token } = credentials(req)
        const commandId = req.headers['x-command-id'] ?? req.id
        if (typeof commandId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(commandId))
          return reply.code(400).send({ ok: false, error: 'INVALID' })
        const { result, secret } = await db.call({
          kind: 'identity',
          input: req.body,
          device,
          token,
          commandId,
        })
        if (secret)
          reply.header(
            'set-cookie',
            cookieName +
              '=' +
              secret +
              (config.store ? '; Path=/api' : '; Path=/api/identity') +
              '; HttpOnly; SameSite=Strict; Max-Age=' +
              pairingSeconds +
              (tls ? '; Secure' : ''),
          )
        if (!result.ok)
          reply.code(
            result.error === 'BLOCKED'
              ? 429
              : result.error === 'UNAUTHENTICATED'
                ? 401
                : result.error === 'FORBIDDEN' || result.error === 'UNPAIRED'
                  ? 403
                  : 409,
          )
        if (result.ok && !['touch', 'status'].includes(req.body.action)) {
          const login =
            req.body.action === 'login' && result.session
              ? { employeeId: result.session.employeeId, device }
              : undefined
          await refresh(false, login)
        }
        return result
      },
    )
    if (config.identityOnly) return app
    const endpoint = (url: string, route: StoreJob['route'], method: 'GET' | 'POST') => {
      app.route({
        url,
        method,
        handler: async (req, reply) => {
          if (req.headers['x-store-version'] !== '1')
            return reply
              .code(409)
              .send({ ok: false, error: { code: 'UPGRADE_REQUIRED', requestId: req.id } })
          const { status, body, restart } = await db.call({
            kind: 'store',
            route,
            ...credentials(req),
            approval:
              typeof req.headers['x-approval-id'] === 'string' ? req.headers['x-approval-id'] : '',
            input: req.body,
            requestId: req.id,
          })
          if (restart) {
            await stop?.()
            stop = printer()
          }
          if (
            (route === 'command' ||
              (['kitchen', 'm8', 'm9', 'm10', 'm12'].includes(route) &&
                req.body &&
                typeof req.body === 'object' &&
                ('commandId' in req.body || 'id' in req.body))) &&
            status === 200
          )
            await refresh(true)
          return reply.code(status).send(body)
        },
      })
    }
    endpoint('/api/state', 'state', 'GET')
    endpoint('/api/m8', 'm8', 'POST')
    endpoint('/api/m9', 'm9', 'POST')
    endpoint('/api/m10', 'm10', 'POST')
    endpoint('/api/m12', 'm12', 'POST')
    endpoint('/api/kitchen', 'kitchen', 'POST')
    endpoint('/api/settings/history', 'archive', 'GET')
    endpoint('/api/commands', 'command', 'POST')
    endpoint('/api/receipt', 'receipt', 'POST')
    endpoint('/api/approval', 'approval', 'POST')
    endpoint('/api/audit', 'audit', 'POST')
    endpoint('/api/contact', 'contact', 'POST')
    app.get('/api/events', { websocket: true }, (socket, req) => {
      if (req.url !== '/api/events?v=1') return socket.close(1008)
      const { device } = credentials(req)
      const timer = setTimeout(() => socket.close(1008), 5000)
      let token = ''
      let employeeId: string | undefined
      async function check(notify: boolean, login?: Login) {
        try {
          const result = await db.call({
            kind: 'store',
            route: 'events',
            token,
            device,
            requestId: req.id,
          })
          if (socket.readyState !== 1) return
          if (result.status !== 200) {
            if (employeeId && result.status === 401) {
              const moved = login && login.employeeId === employeeId && login.device !== device
              socket.send(moved ? 'session-replaced' : 'session-revoked')
            }
            return socket.close(1008)
          }
          if (typeof result.body !== 'string') return socket.close(1011)
          employeeId = result.body
          if (notify) socket.send('refresh')
        } catch {
          socket.close(1011)
        }
      }
      socket.once('message', (data, binary) => {
        clearTimeout(timer)
        token = data.toString()
        if (binary || !/^[A-Za-z0-9_-]{43}$/.test(token)) return socket.close(1008)
        subscribers.add(check)
        void check(true)
      })
      socket.once('close', () => {
        clearTimeout(timer)
        subscribers.delete(check)
      })
    })
    const monitor = setInterval(() => void refresh(false), 2000)
    monitor.unref()
    app.addHook('onClose', async () => {
      clearInterval(monitor)
    })
    return app
  }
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
