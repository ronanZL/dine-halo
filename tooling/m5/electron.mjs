import { app, dialog } from 'electron'
import { openTerminal } from './electron-window.mjs'

openTerminal()
  .then((terminal) => {
    app.on('second-instance', () => {
      if (terminal.isMinimized()) terminal.restore()
      terminal.focus()
    })
  })
  .catch(() => {
    dialog.showErrorBox(
      'DineHalo',
      '请核对门店主机地址、服务和证书，确认本机没有重复启动。\nCheck Store Core address, availability and certificate. Check for another terminal window.',
    )
    app.exit(1)
  })
