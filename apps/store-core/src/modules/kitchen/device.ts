import { execFile } from 'node:child_process'
import net from 'node:net'
import { join } from 'node:path'
import { printerTarget } from './config.ts'
import type { TicketBody } from './jobs.ts'
import { ticketLines } from './ticket.ts'

type Evidence = { outcome: 'submitted' | 'unsent' | 'unknown'; detail: string }

// Store data is JSON on stdin. The command is constant, with no interpolated queue or ticket text.
// Use a single GDI+ layout for Windows queues and Chinese text on ESC/POS printers.
const draw = `
$ErrorActionPreference='Stop'
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)
$data=[Console]::In.ReadToEnd() | ConvertFrom-Json
Add-Type -AssemblyName System.Drawing
$w=[int]$data.width
$h=[int]$data.lineHeight * $data.lines.Count
$image=[Drawing.Bitmap]::new($w,$h,[Drawing.Imaging.PixelFormat]::Format24bppRgb)
$g=[Drawing.Graphics]::FromImage($image)
$g.Clear([Drawing.Color]::White)
$g.TextRenderingHint=[Drawing.Text.TextRenderingHint]::AntiAliasGridFit
$font=[Drawing.Font]::new('Microsoft YaHei',[single]($data.lineHeight*0.68),[Drawing.GraphicsUnit]::Pixel)
$y=0
foreach ($line in $data.lines) {
  $factor=[Math]::Min(1.0,($w-2.0)/[Math]::Max(1.0,$g.MeasureString($line,$font).Width))
  $g.ScaleTransform([single]$factor,1)
  $g.DrawString($line,$font,[Drawing.Brushes]::Black,0,[single]$y)
  $g.ResetTransform()
  $y+=$data.lineHeight
}
$font.Dispose()
$g.Dispose()
if(!$data.queue){
  $rect=[Drawing.Rectangle]::new(0,0,$w,$h)
  $locked=$image.LockBits($rect,[Drawing.Imaging.ImageLockMode]::ReadOnly,$image.PixelFormat)
  $bytes=[byte[]]::new($locked.Stride*$h)
  [Runtime.InteropServices.Marshal]::Copy($locked.Scan0,$bytes,0,$bytes.Length)
  $image.UnlockBits($locked)
  [Console]::OpenStandardOutput().Write($bytes,0,$bytes.Length)
}else{
  $doc=[Drawing.Printing.PrintDocument]::new()
  $doc.DocumentName='DineHalo'
  $doc.PrintController=[Drawing.Printing.StandardPrintController]::new()
  $doc.PrinterSettings.PrinterName=$data.queue
  if(!$doc.PrinterSettings.IsValid){exit 42}
  $doc.PrinterSettings.PrintToFile=$false
  $paperWidth=[int][Math]::Round($data.mm*100/25.4)
  $paperHeight=[int][Math]::Ceiling($h*100/203)+32
  $doc.DefaultPageSettings.PaperSize=[Drawing.Printing.PaperSize]::new('Ticket',$paperWidth,$paperHeight)
  $doc.add_PrintPage({
    param($sender,$page)
    $scale=[Math]::Min((100.0/203),$page.PageSettings.PrintableArea.Width/$w)
    $page.Graphics.DrawImage($image,[single]0,[single]0,[single]($w*$scale),[single]($h*$scale))
    $page.HasMorePages=$false
  })
  [Console]::WriteLine('submitting')
  $doc.Print()
  [Console]::WriteLine('submitted')
  $doc.Dispose()
}
$image.Dispose()
`

function windows(lines: string[], width: number, large: boolean, queue?: string): Promise<Buffer> {
  const lineHeight = large ? 56 : 28
  if (process.platform !== 'win32' || !lines.length || lines.length * lineHeight > 16000)
    return Promise.reject(Error('unsupported'))
  return new Promise((resolve, reject) => {
    const executable = join(
      process.env.SystemRoot ?? 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe',
    )
    const child = execFile(
      executable,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', draw],
      {
        windowsHide: true,
        timeout: 12000,
        maxBuffer: 32 * 1024 * 1024,
        encoding: 'buffer',
      },
      (error, stdout) => {
        if (
          queue &&
          stdout.toString().includes('submitting') &&
          !stdout.toString().includes('submitted')
        )
          reject(Error('unknown'))
        else if (error) reject(error)
        else resolve(stdout)
      },
    )
    child.stdin
      ?.on('error', () => {})
      .end(JSON.stringify({ lines, width, lineHeight, queue, mm: width === 384 ? 58 : 80 }))
  })
}

export async function rasterize(lines: string[], width: 384 | 576, large: boolean) {
  const pixels = await windows(lines, width, large)
  const h = lines.length * (large ? 56 : 28)
  if (pixels.length !== width * h * 3) throw Error('raster')
  const output = Buffer.alloc((width * h) / 8)
  for (let i = 0; i < output.length; i++) {
    let byte = 0
    for (let j = 0; j < 8; j++) if (pixels[(8 * i + j) * 3]! < 160) byte |= 128 >> j
    output[i] = byte
  }
  return Buffer.concat([
    Buffer.from([27, 64, 29, 118, 48, 0, width / 8, 0, h & 255, h >> 8]),
    output,
    Buffer.from([10, 10, 10, 29, 86, 66, 0]),
  ])
}

function sendRaw(host: string, data: Buffer): Promise<Evidence> {
  return new Promise((resolve) => {
    let writing = false
    let done = false
    const socket = net.createConnection({ host, port: 9100 })
    function finish(result: Evidence) {
      if (done) return
      done = true
      clearTimeout(timer)
      socket.destroy()
      resolve(result)
    }
    const fail = () =>
      finish(
        writing
          ? { outcome: 'unknown', detail: 'tcp interrupted during write' }
          : { outcome: 'unsent', detail: 'tcp connection failed' },
      )
    const timer = setTimeout(fail, 5000)
    socket.once('error', fail).once('close', fail)
    socket.once('connect', () => {
      if (done) return
      writing = true
      socket.end(data)
    })
    socket.once('finish', () => finish({ outcome: 'submitted', detail: 'tcp write flushed' }))
  })
}

export async function sendTicket(body: TicketBody): Promise<Evidence> {
  const printer = body.target
  const destination = printer && printerTarget(printer)
  if (!printer || !destination) return { outcome: 'unsent', detail: 'invalid destination' }
  const lines = ticketLines(body)
  const width = printer.width === 58 ? 384 : 576
  if (printer.kind === 'windows') {
    try {
      const result = await windows(lines, width, printer.large, destination)
      if (result.toString().includes('submitted'))
        return { outcome: 'submitted', detail: 'windows queue accepted' }
    } catch (error) {
      if (error instanceof Error && error.message !== 'unknown' && !('killed' in error && error.killed))
        return { outcome: 'unsent', detail: 'windows setup failed' }
    }
    return { outcome: 'unknown', detail: 'windows result unavailable' }
  }
  try {
    const text = lines.join('\n') + '\n\n\n'
    const bytes =
      Buffer.byteLength(text) === text.length
        ? Buffer.concat([
            Buffer.from([27, 64, 29, 33, printer.large ? 17 : 0]),
            Buffer.from(text),
            Buffer.from([29, 86, 66, 0]),
          ])
        : await rasterize(lines, width, printer.large)
    return await sendRaw(destination, bytes)
  } catch {
    return { outcome: 'unsent', detail: 'unable to prepare tcp job' }
  }
}
