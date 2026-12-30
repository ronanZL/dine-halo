import { isIPv4 } from 'node:net'
import { createHash } from 'node:crypto'

// Match Store Core's numeric host policy. Requiring canonical input also rejects
// URL parser aliases, credentials, empty query fragments and path normalization.
export function target(origin) {
  const u = new URL(origin)
  const host = u.hostname
  if (
    origin !== u.origin ||
    !isIPv4(host) ||
    u.port === '0' ||
    !(host === '127.0.0.1' || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) ||
    !(u.protocol === 'https:' || (u.protocol === 'http:' && host === '127.0.0.1'))
  )
    throw Error('Invalid store origin')
  return origin + '/?store=1'
}

export function webPreferences(entry) {
  return {
    partition: 'persist:store-' + createHash('sha256').update(entry).digest('hex'),
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    webviewTag: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    devTools: false,
    navigateOnDragDrop: false,
    spellcheck: false,
  }
}

export function allowed(entry, { resourceType, url, method }) {
  const { origin } = new URL(entry)
  if (resourceType === 'mainFrame') return method === 'GET' && url === entry
  if (resourceType === 'webSocket')
    return method === 'GET' && url === origin.replace(/^http/, 'ws') + '/api/events?v=1'
  if (!url.startsWith(origin + '/')) return false
  const path = url.slice(origin.length)
  if (resourceType === 'xhr') {
    if (method === 'POST')
      return /^\/api\/(identity|audit|approval|contact|receipt|commands)$/.test(path)
    return method === 'GET' && ['/api/state', '/api/settings/history'].includes(path)
  }
  return (
    method === 'GET' &&
    ['script', 'stylesheet', 'other'].includes(resourceType) &&
    /^\/assets\/[\w-]+\.(js|css)$/.test(path)
  )
}
