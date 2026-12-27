import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath } from 'node:url'
const root = fileURLToPath(new URL('../../', import.meta.url))
function port(n: string | undefined, fallback: number) {
  const value = Number(n ?? fallback)
  if (!Number.isInteger(value) || value < 1 || value > 65535) throw Error('Invalid port')
  return value
}
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, root, '')
  const target = 'http://127.0.0.1:' + port(env.STORE_PORT, 4310)
  return {
    plugins: [react(), tailwindcss()],
    envDir: root,
    server: {
      host: '127.0.0.1',
      strictPort: true,
      port: port(env.POS_PORT, 5173),
      proxy: { '/api': { target, ws: true } },
    },
  }
})
