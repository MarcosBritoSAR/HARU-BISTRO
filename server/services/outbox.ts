import { config } from '../config.ts'
import { db } from '../db.ts'
import { hmac, prefixedId } from '../lib/crypto.ts'
import { nowIso } from '../lib/time.ts'

// Outbox transacional (DOCUMENT.md §7). O evento é gravado na mesma transação da mudança de negócio
// e publicado depois pelo worker. Se n8n/WhatsApp estiverem fora, a operação continua e o evento aguarda retry.

export function enqueueEvent(
  storeId: number,
  type: string,
  aggregate: { type: string; id: string; version?: number },
  data: Record<string, unknown>,
) {
  const eventId = prefixedId('evt')
  const payload = {
    event_id: eventId,
    type,
    occurred_at: nowIso(),
    aggregate: { type: aggregate.type, id: aggregate.id, version: aggregate.version ?? null },
    data,
  }
  db.insert('outbox_events', {
    event_id: eventId,
    store_id: storeId,
    type,
    aggregate_type: aggregate.type,
    aggregate_id: aggregate.id,
    aggregate_version: aggregate.version ?? null,
    payload: JSON.stringify(payload),
    status: 'PENDING',
    attempts: 0,
    next_attempt_at: nowIso(),
    created_at: nowIso(),
  })
  return eventId
}

const MAX_ATTEMPTS = 8
type OutboxRow = { id: number; event_id: string; payload: string; attempts: number }

async function deliver(row: OutboxRow) {
  if (!config.n8nWebhookUrl) {
    db.update('outbox_events', row.id, { status: 'SKIPPED', last_error: 'N8N_WEBHOOK_URL não configurada', sent_at: nowIso() })
    return
  }
  try {
    const response = await fetch(config.n8nWebhookUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-event-id': row.event_id,
        'x-signature': hmac(config.n8nSecret, row.payload),
      },
      body: row.payload,
      signal: AbortSignal.timeout(8000),
    })
    if (response.ok) {
      db.update('outbox_events', row.id, { status: 'SENT', attempts: row.attempts + 1, sent_at: nowIso(), last_error: null })
      return
    }
    // 4xx (exceto 408/429) = erro permanente.
    const permanent = response.status >= 400 && response.status < 500 && ![408, 429].includes(response.status)
    fail(row, `HTTP ${response.status}`, permanent)
  } catch (error) {
    fail(row, error instanceof Error ? error.message : String(error), false)
  }
}

function fail(row: OutboxRow, message: string, permanent: boolean) {
  const attempts = row.attempts + 1
  const dead = permanent || attempts >= MAX_ATTEMPTS
  // Backoff exponencial: 30s, 1m, 2m, 4m... até 1h.
  const delay = Math.min(30_000 * 2 ** (attempts - 1), 3_600_000)
  db.update('outbox_events', row.id, {
    status: dead ? 'DEAD' : 'FAILED',
    attempts,
    last_error: message.slice(0, 500),
    next_attempt_at: new Date(Date.now() + delay).toISOString(),
  })
}

let running = false
export async function processOutbox() {
  if (running) return
  running = true
  try {
    const rows = db.all<OutboxRow>(
      `SELECT id, event_id, payload, attempts FROM outbox_events
       WHERE status IN ('PENDING','FAILED') AND next_attempt_at <= ? ORDER BY id LIMIT 20`,
      nowIso(),
    )
    for (const row of rows) await deliver(row)
  } finally {
    running = false
  }
}

export function retryEvent(id: number) {
  return db.run(
    `UPDATE outbox_events SET status = 'PENDING', next_attempt_at = ?, last_error = NULL WHERE id = ? AND status IN ('FAILED','DEAD','SKIPPED')`,
    nowIso(),
    id,
  ).changes
}
