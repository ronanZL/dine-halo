import { createCloud } from './server.ts'
const { DINEHALO_TEST_PG, DINEHALO_CLOUD_TOKEN, DINEHALO_CLOUD_STORE, DINEHALO_MANAGER_TOKEN } =
  process.env
if (!DINEHALO_TEST_PG || !DINEHALO_CLOUD_TOKEN || !DINEHALO_CLOUD_STORE || !DINEHALO_MANAGER_TOKEN)
  throw Error('Missing local Cloud Core environment')
const { app, provision } = await createCloud(DINEHALO_TEST_PG)
await provision(
  DINEHALO_CLOUD_STORE,
  DINEHALO_MANAGER_TOKEN,
  DINEHALO_CLOUD_TOKEN,
  process.env.DINEHALO_ENV === 'm7',
)
console.log(await app.listen({ port: Number(process.env.CLOUD_PORT ?? 4389), host: '127.0.0.1' }))
