import { preview } from 'vite'
import { fileURLToPath } from 'node:url'
export async function serve(target: string) {
  const server = await preview({
    root: fileURLToPath(new URL('../', import.meta.url)),
    configFile: false,
    logLevel: 'silent',
    preview: { host: '127.0.0.1', port: 0, proxy: { '/api': { target, ws: true } } },
  })
  const address = server.httpServer.address()
  if (!address || typeof address === 'string') throw Error('No address')
  return { url: 'http://127.0.0.1:' + address.port, close: () => server.close() }
}
