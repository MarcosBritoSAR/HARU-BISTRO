import { db } from '../db.ts'
import { nowIso } from '../lib/time.ts'
import type { Actor } from './context.ts'

const SENSITIVE = /password|token|secret|code_hash/i

function scrub(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(scrub)
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, SENSITIVE.test(k) ? '[omitido]' : scrub(v)]),
  )
}

/** Registro imutável de auditoria (RF-006, RNF-012). */
export function audit(
  actor: Actor,
  action: string,
  entity: string,
  entityId: string | number | null,
  before?: unknown,
  after?: unknown,
) {
  db.insert('audit_logs', {
    store_id: actor.storeId,
    actor_type: actor.type,
    actor_id: actor.id ?? null,
    actor_name: actor.name,
    action,
    entity,
    entity_id: entityId === null ? null : String(entityId),
    before: before === undefined ? null : JSON.stringify(scrub(before)),
    after: after === undefined ? null : JSON.stringify(scrub(after)),
    ip: actor.ip ?? null,
    user_agent: actor.userAgent?.slice(0, 300) ?? null,
    request_id: actor.requestId ?? null,
    created_at: nowIso(),
  })
}
