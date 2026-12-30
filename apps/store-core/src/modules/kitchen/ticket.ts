import type { WorkBody } from '@dinehalo/contracts'
import type { TicketBody } from './jobs.ts'

// Receipt fonts reserve two cells for CJK. Keep control bytes out of all device text.
function wrap(lines: string[], columns: number) {
  const output: string[] = []
  for (const raw of lines) {
    for (const line of raw.split(/\r?\n/)) {
      let current = '',
        used = 0
      for (const char of line) {
        const code = char.codePointAt(0)!
        if (code < 32 || (code >= 127 && code < 160)) continue
        const width = code < 256 ? 1 : 2
        if (used + width > columns) {
          output.push(current)
          current = ''
          used = 0
        }
        current += char
        used += width
      }
      output.push(current)
    }
  }
  return output
}

export function ticketLines(body: TicketBody): string[] {
  const { target, work, previous } = body
  const language = target?.language ?? 'both'
  const label = (zh: string, en: string) =>
    language === 'zh' ? zh : language === 'en' ? en : zh + ' / ' + en
  const translated = (line: string) => {
    const parts = line.split(' / ')
    return parts.length === 2 ? label(parts[0]!, parts[1]!) : line
  }
  const lines = [body.title.includes('COPY ONLY') ? body.title : translated(body.title)]
  if (work) {
    if (body.station) lines.push(body.station)
    if (work.tableId) lines.push(label('桌', 'Table') + ' ' + work.tableId)
    if (work.pickup !== null) lines.push(label('取餐', 'Pickup') + ' #' + work.pickup)
    if (work.seat !== null) lines.push(label('座', 'Seat') + ' ' + work.seat)
    lines.push(label('批次', 'Batch') + ' ' + work.batchNo + '   x1')
    function dish(item: WorkBody) {
      lines.push(item.code + ' ' + label(item.zh, item.en))
      if (item.spec) lines.push(item.spec)
      for (const modifier of item.modifiers) lines.push('* ' + translated(modifier))
      if (item.note) lines.push(label('备注', 'Note') + ' ' + item.note)
    }
    if (previous) {
      lines.push(label('原做法', 'Before'))
      dish(previous)
      if (!body.title.includes('VOID')) lines.push(label('新做法', 'After'))
    }
    if (!previous || !body.title.includes('VOID')) dish(work)
    if (work.reason) lines.push(label('原因', 'Reason') + ' ' + work.reason)
    if (body.orderId) lines.push(label('单', 'Order') + ' ' + body.orderId)
    if (body.portionId) lines.push(label('份', 'Portion') + ' ' + body.portionId)
  }
  lines.push(...body.lines)
  return wrap(lines, (target?.width === 58 ? 32 : 48) / (target?.large ? 2 : 1))
}
