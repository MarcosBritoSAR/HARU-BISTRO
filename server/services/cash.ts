import { db, tx } from '../db.ts'
import { businessRule, notFound } from '../lib/errors.ts'
import { nowIso } from '../lib/time.ts'
import { audit } from './audit.ts'
import type { Actor } from './context.ts'

// Caixa resumido (RF-067).

type SessionRow = {
  id: number
  store_id: number
  opened_by_name: string
  opened_at: string
  opening_cents: number
  closed_by_name: string | null
  closed_at: string | null
  expected_cents: number | null
  counted_cents: number | null
  difference_cents: number | null
  note: string | null
}

function salesDuring(storeId: number, from: string, to: string) {
  return db.all<{ payment_method: string; orders: number; total: number }>(
    `SELECT payment_method, COUNT(*) orders, SUM(total_cents) total FROM orders
     WHERE store_id = ? AND status = 'COMPLETED' AND payment_status = 'PAID' AND completed_at >= ? AND completed_at < ?
     GROUP BY payment_method`,
    storeId,
    from,
    to,
  )
}

export function sessionSummary(session: SessionRow) {
  const end = session.closed_at ?? new Date(Date.now() + 1000).toISOString()
  const sales = salesDuring(session.store_id, session.opened_at, end)
  const movements = db.all<{ id: number; type: string; amount_cents: number; reason: string; user_name: string; created_at: string }>(
    'SELECT id, type, amount_cents, reason, user_name, created_at FROM cash_movements WHERE session_id = ? ORDER BY id',
    session.id,
  )
  const cashSales = sales.find((s) => s.payment_method === 'CASH')?.total ?? 0
  const supplies = movements.filter((m) => m.type === 'SUPPLY').reduce((s, m) => s + m.amount_cents, 0)
  const withdrawals = movements.filter((m) => m.type === 'WITHDRAWAL').reduce((s, m) => s + m.amount_cents, 0)
  const expected = session.opening_cents + cashSales + supplies - withdrawals
  return {
    id: session.id,
    openedBy: session.opened_by_name,
    openedAt: session.opened_at,
    openingCents: session.opening_cents,
    closedBy: session.closed_by_name,
    closedAt: session.closed_at,
    countedCents: session.counted_cents,
    differenceCents: session.difference_cents,
    note: session.note,
    sales: sales.map((s) => ({ method: s.payment_method, orders: s.orders, total: s.total })),
    movements: movements.map((m) => ({ id: m.id, type: m.type, amountCents: m.amount_cents, reason: m.reason, user: m.user_name, at: m.created_at })),
    cashSalesCents: cashSales,
    suppliesCents: supplies,
    withdrawalsCents: withdrawals,
    expectedCents: session.closed_at ? (session.expected_cents ?? expected) : expected,
  }
}

export function currentSession(storeId: number) {
  return db.get<SessionRow>('SELECT * FROM cash_sessions WHERE store_id = ? AND closed_at IS NULL ORDER BY id DESC LIMIT 1', storeId)
}

export function openCash(actor: Actor, openingCents: number) {
  return tx(() => {
    if (currentSession(actor.storeId)) throw businessRule('CASH_ALREADY_OPEN', 'Já existe um caixa aberto.')
    const id = db.insert('cash_sessions', {
      store_id: actor.storeId,
      opened_by: actor.id,
      opened_by_name: actor.name,
      opened_at: nowIso(),
      opening_cents: openingCents,
    })
    audit(actor, 'cash.open', 'cash_session', id, undefined, { opening_cents: openingCents })
    return id
  })
}

export function addCashMovement(actor: Actor, type: 'SUPPLY' | 'WITHDRAWAL', amountCents: number, reason: string) {
  const session = currentSession(actor.storeId)
  if (!session) throw businessRule('CASH_CLOSED', 'Abra o caixa primeiro.')
  if (amountCents <= 0) throw businessRule('INVALID_AMOUNT', 'Valor inválido.')
  db.insert('cash_movements', {
    session_id: session.id,
    type,
    amount_cents: amountCents,
    reason,
    user_id: actor.id,
    user_name: actor.name,
    created_at: nowIso(),
  })
  audit(actor, `cash.${type.toLowerCase()}`, 'cash_session', session.id, undefined, { amount_cents: amountCents, reason })
}

export function closeCash(actor: Actor, countedCents: number, note?: string | null) {
  return tx(() => {
    const session = currentSession(actor.storeId)
    if (!session) throw notFound('Nenhum caixa aberto.')
    const summary = sessionSummary(session)
    const difference = countedCents - summary.expectedCents
    if (difference !== 0 && !note?.trim()) throw businessRule('JUSTIFICATION_REQUIRED', 'Justifique a diferença de caixa.')
    db.update('cash_sessions', session.id, {
      closed_by: actor.id,
      closed_by_name: actor.name,
      closed_at: nowIso(),
      expected_cents: summary.expectedCents,
      counted_cents: countedCents,
      difference_cents: difference,
      note: note?.trim() || null,
    })
    audit(actor, 'cash.close', 'cash_session', session.id, undefined, { expected: summary.expectedCents, counted: countedCents, difference })
    return session.id
  })
}

export function listSessions(storeId: number) {
  return db.all<SessionRow>('SELECT * FROM cash_sessions WHERE store_id = ? ORDER BY id DESC LIMIT 30', storeId)
}
