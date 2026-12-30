import { app, BrowserWindow, Menu } from 'electron'
import { allowed, target, webPreferences } from './electron-policy.mjs'

export async function openTerminal(hidden = false) {
  const entry = target(process.env.DINEHALO_ORIGIN)
  if (
    [
      'ignore-certificate-errors',
      'ignore-certificate-errors-spki-list',
      'allow-insecure-localhost',
      'disable-web-security',
      'no-sandbox',
      'remote-debugging-port',
    ].some((key) => app.commandLine.hasSwitch(key))
  )
    throw Error('Unsafe terminal flags')
  app.enableSandbox()
  app.setName('DineHalo')
  if (!app.requestSingleInstanceLock()) throw Error('Terminal already open')
  await app.whenReady()
  Menu.setApplicationMenu(null)
  const win = new BrowserWindow({
    width: 1366,
    height: 860,
    minWidth: 1024,
    minHeight: 768,
    show: false,
    backgroundColor: '#f3f7f6',
    title: 'DineHalo',
    webPreferences: webPreferences(entry),
  })
  const contents = win.webContents
  const session = contents.session
  session.webRequest.onBeforeRequest((details, done) => done({ cancel: !allowed(entry, details) }))
  session.setPermissionRequestHandler((_contents, _permission, done) => done(false))
  session.setPermissionCheckHandler(() => false)
  const deny = (event) => event.preventDefault()
  session.on('will-download', deny)
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-attach-webview', deny)
  contents.on('will-navigate', deny)
  contents.on('will-frame-navigate', deny)
  contents.on('will-redirect', deny)
  contents.on('did-navigate-in-page', (_event, url, main) => {
    if (main && url !== entry) win.destroy()
  })
  app.on('window-all-closed', async () => {
    session.flushStorageData()
    try {
      await session.cookies.flushStore()
      app.exit(0)
    } catch {
      app.exit(1)
    }
  })
  await win.loadURL(entry)
  if (contents.getURL() !== entry) throw Error('Unexpected terminal document')
  if (!hidden) win.show()
  return win
}
