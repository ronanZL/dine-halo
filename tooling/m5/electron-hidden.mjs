import { app, BrowserWindow } from 'electron'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { openTerminal } from './electron-window.mjs'
let step = 'startup'
async function probe() {
  const first = process.env.DINEHALO_STEP === 'setup'
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.DINEHALO_ORIGIN))
    throw Error('Missing test origin')
  const win = await openTerminal(true)
  const wc = win.webContents
  const evaluate = (source) => wc.executeJavaScript(source)
  step = 'renderer isolation'
  assert.equal(win.isVisible(), false)
  assert.ok(
    await evaluate(
      "typeof require==='undefined'&&typeof process==='undefined'&&typeof Buffer==='undefined'",
    ),
  )
  step = 'store page'
  const selector = first ? 'form' : '[role=group]'
  for (let i = 0; i < 90 && !(await evaluate("!!document.querySelector('" + selector + "')")); i++)
    await wait(100)
  assert.ok(await evaluate("!!document.querySelector('" + selector + "')"))
  step = 'pairing'
  if (first) {
    assert.equal(
      await evaluate(
        `fetch('/api/identity',{method:'POST',headers:{'Content-Type':'application/json','X-Command-Id':crypto.randomUUID()},body:JSON.stringify({v:1,action:'setup',name:'Test owner',newPin:'0358',confirm:'0358'})}).then(r=>r.json()).then(r=>r.ok&&r.paired)`,
      ),
      true,
    )
  } else {
    assert.equal(
      await evaluate(
        `fetch('/api/identity',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({v:1,action:'status'})}).then(r=>r.json()).then(r=>r.ok&&r.paired&&!r.session)`,
      ),
      true,
    )
  }
  if (!first) {
    step = 'authenticated snapshot and WebSocket refresh'
    const ok = await evaluate(`(async()=>{
    const response=await fetch('/api/identity',{method:'POST',headers:{'Content-Type':'application/json','X-Command-Id':crypto.randomUUID()},body:JSON.stringify({v:1,action:'login',pin:'0358'})})
    const {token}=await response.json()
    if(!token)return false
    const snapshot=await fetch('/api/state',{headers:{Authorization:'Bearer '+token,'X-Store-Version':'1'}})
    if(!snapshot.ok)return false
    const event=await new Promise(resolve=>{
     const ws=new WebSocket(location.origin.replace(/^http/,'ws')+'/api/events?v=1')
     ws.onopen=()=>ws.send(token)
     ws.onmessage=e=>{resolve(e.data==='refresh');ws.close()}
     ws.onerror=()=>resolve(false)
     ws.onclose=()=>resolve(false)
     setTimeout(()=>resolve(false),5000)
    })
    await fetch('/api/identity',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({v:1,action:'logout'})})
    return event
   })()`)
    assert.ok(ok)
  }
  step = 'containment'
  const url = wc.getURL()
  await evaluate("window.open('/?identity=1');location.assign('/?identity=1');void 0")
  await wait(300)
  assert.equal(wc.getURL(), url)
  assert.equal(BrowserWindow.getAllWindows().length, 1)
  assert.equal(await evaluate("fetch('/api/health').then(()=>false,()=>true)"), true)
  console.log(
    'Electron',
    process.versions.electron,
    first ? 'paired' : 'pairing persisted',
    '· isolated hidden window',
  )
  win.close()
}
probe().catch((error) => {
  console.error('Electron probe failed at', step, error.name, error.code ?? '')
  app.exit(1)
})
