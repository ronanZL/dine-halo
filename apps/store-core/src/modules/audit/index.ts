import { sql } from 'kysely'
import type { DB } from '../../platform/schema.ts'

type Filters = {
  day?: string
  order?: string
  terminal?: string
  employee?: string
  outcome?: 'success' | 'failure'
  offset?: number
}
function valid(value: unknown): value is Filters {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  )
    return false
  return Object.entries(value).every(([key, v]) => {
    if (key === 'offset') return Number.isSafeInteger(v) && v >= 0
    if (key === 'outcome') return v === 'success' || v === 'failure'
    return (
      ['day', 'employee', 'terminal', 'order'].includes(key) && typeof v === 'string' && v.length <= 128
    )
  })
}
type RecordRow = {
  source: 'business' | 'identity'
  seq: number
  at: string
  day: string | null
  dayId: string | null
  commandId: string | null
  linkedReason: string | null
  action: string
  outcome: 'success' | 'failure'
  actor: string
  approver: string
  terminal: string
  target: string
  detail: string
}
// Reasons are free text. Never forward raw requests, snapshots or failure payloads.
function redact(text: unknown): string {
  return typeof text === 'string'
    ? text
        .replace(/(?:\+?\d[\s().-]*){4,}/g, '***')
        .replace(/[a-zA-Z0-9_-]{24,}/g, '***')
        .slice(0, 240)
    : ''
}
function summary(value: unknown) {
  if (typeof value === 'number') return String(value)
  if (!value || typeof value !== 'object') return ''
  return Object.entries(value)
    .filter(
      ([key, v]) =>
        ['name', 'role', 'active', 'temporary', 'seconds', 'amount', 'total', 'version'].includes(key) &&
        ['string', 'number', 'boolean'].includes(typeof v),
    )
    .map(([key, v]) => key + ' ' + redact(String(v)))
    .join(', ')
}
function present({ detail, linkedReason, ...row }: RecordRow) {
  let reason = '',
    changes = ''
  if (row.outcome === 'failure') {
    reason = /^[A-Z_]{1,48}$/.test(detail) ? detail : ''
  } else if (detail.startsWith('{')) {
    try {
      const data = JSON.parse(detail)
      reason = [redact(data.reason ?? linkedReason), redact(data.restock?.reason)]
        .filter(Boolean)
        .join(' / ')
      const before = summary(data.before),
        after = summary(data.after)
      if (before || after) changes = [before || '—', after || '—'].join(' → ')
    } catch {
      /* Do not expose malformed legacy detail. */
    }
  } else if (row.action === 'contact')
    reason = detail.split(' · ')[0]?.match(/^(查看号码|请求复制号码|精确查找待取号码)$/)?.[0] ?? ''
  else if (row.action === 'revokeDevice' || row.action === 'unblock') reason = redact(detail)
  return { ...row, reason, changes }
}
export async function searchAudit(db: DB, filters: unknown) {
  if (!valid(filters)) return { ok: false, error: 'INVALID' } as const
  const day = filters.day?.trim() ?? ''
  const order = filters.order?.trim() ?? ''
  const employee = filters.employee?.trim() ?? ''
  const terminal = filters.terminal?.trim() ?? ''
  const outcome = filters.outcome ?? ''
  // Preserve the recorded business day. Events without a day use the actual
  // open/close interval, including after midnight and same-date reopenings.
  const query = sql<RecordRow>`
    WITH identities AS (
      SELECT *, CASE WHEN action LIKE 'approval:%' AND json_valid(detail)
        THEN detail ELSE '{}' END AS grant_info FROM identity_audit
    ),events AS (
      SELECT 'business' source, seq, at, day_id, kind action, actor, terminal,
        entity_id target, outcome, detail,command_id,
        NULL AS linkedReason,'' AS grantApprover,
        CASE WHEN json_valid(detail) THEN detail ELSE '{}' END body
      FROM audit
      UNION ALL
      SELECT 'identity',i.seq,strftime('%Y-%m-%dT%H:%M:%fZ',i.at/1000.0,'unixepoch'),
        b.day_id,i.action,i.actor,i.device,
        CASE WHEN i.action LIKE 'approval:%'
          THEN coalesce(b.entity_id,json_extract(i.grant_info,'$.target'),'') ELSE i.target END,
        CASE i.success WHEN 1 THEN 'success' ELSE 'failure' END,i.detail,b.command_id,
        CASE WHEN json_valid(b.detail) THEN json_extract(b.detail,'$.reason') END,
        json_extract(i.grant_info,'$.approver'),CASE WHEN json_valid(b.detail) THEN b.detail ELSE '{}' END
      FROM identities i LEFT JOIN audit b ON json_extract(i.grant_info,'$.route')='command'
        AND b.command_id=json_extract(i.grant_info,'$.target') AND b.outcome='success' AND b.actor=i.actor
    ), enriched AS (
      SELECT *,CASE WHEN action='contact' AND instr(detail,' · ')>0
        THEN substr(detail,instr(detail,' · ')+3)
        ELSE coalesce(nullif(grantApprover,''),json_extract(body,'$.approvedBy'),json_extract(body,'$.restock.approvedBy'),
          json_extract(body,'$.assistedBy'),'') END AS verifier
      FROM events
      WHERE (${outcome}='' OR outcome=${outcome}) AND
        (${order}='' OR (source='identity' AND action='approval' AND outcome='failure' AND target=${order})
        OR ((source='business' OR action LIKE 'approval:%') AND
          (target=${order} OR json_extract(body,'$.target')=${order} OR
          EXISTS(SELECT 1 FROM json_each(body,'$.targets') j WHERE CASE WHEN j.type='object' THEN json_extract(j.value,'$.orderId') ELSE j.value END=${order}) OR
          EXISTS(SELECT 1 FROM paid_lines p JOIN paid_bills b ON b.bill_id=p.bill_id
            WHERE b.settlement_id=json_extract(body,'$.paymentId') AND p.order_id=${order}) OR
          EXISTS(SELECT 1 FROM orders o WHERE o.session_id IN(target,json_extract(body,'$.target')) AND o.id=${order}))))
    )
    SELECT e.source,e.seq,e.at,d.date day,coalesce(d.id,e.day_id) dayId,e.action,e.outcome,e.command_id commandId,e.linkedReason,
      coalesce(a.name||' · '||a.id,e.actor) actor,coalesce(v.name||' · '||v.id,e.verifier) approver,
      coalesce(t.name||' · '||t.id,e.terminal) terminal,coalesce(s.name||' · '||s.id,e.target) target,e.detail
    FROM enriched e
    LEFT JOIN days d ON d.id=e.day_id OR
       (e.day_id IS NULL AND d.opened<=e.at AND (d.closed IS NULL OR e.at<d.closed))
    LEFT JOIN employees a ON a.id=e.actor
    LEFT JOIN employees v ON v.id=e.verifier
    LEFT JOIN employees s ON s.id=e.target AND e.source='identity'
    LEFT JOIN identity_devices t ON t.id=CASE WHEN substr(e.terminal,1,4)='POS-' THEN substr(e.terminal,5) ELSE e.terminal END
    WHERE (${day}='' OR d.date=${day} OR coalesce(d.id,e.day_id)=${day})
      AND (${employee}='' OR ${employee} IN(e.actor,e.verifier,s.id)
        OR instr(lower(coalesce(a.name,e.actor)),lower(${employee}))>0
        OR instr(lower(coalesce(v.name,e.verifier)),lower(${employee}))>0
        OR instr(lower(s.name),lower(${employee}))>0)
      AND (${terminal}='' OR ${terminal} IN(e.terminal,t.id)
        OR instr(lower(t.name),lower(${terminal}))>0)
    ORDER BY e.at DESC,e.source,e.seq DESC LIMIT 51 OFFSET ${filters.offset ?? 0}
  `
  const { rows } = await query.execute(db)
  return { ok: true, rows: rows.slice(0, 50).map(present), more: rows.length > 50 } as const
}
