import { db } from '../db.ts'
import { businessRule, notFound } from '../lib/errors.ts'
import { nowIso } from '../lib/time.ts'
import { audit } from './audit.ts'
import type { Actor } from './context.ts'
import { enqueueEvent } from './outbox.ts'
import { inventoryNeeds } from './pricing.ts'

export type InventoryItemRow = {
  id: number
  store_id: number
  name: string
  unit: string
  stock_qty: number
  min_qty: number
  unit_cost_cents: number
  supplier: string | null
  perishable: number
  active: number
}

type MovementType = 'IN' | 'OUT' | 'REVERSAL' | 'LOSS' | 'ADJUST' | 'INVENTORY'

function round(qty: number) {
  return Math.round(qty * 1000) / 1000
}

function move(
  storeId: number,
  itemId: number,
  type: MovementType,
  delta: number,
  opts: { reason?: string | null; orderId?: string | null; userId?: number | null; unitCostCents?: number | null; allowNegative?: boolean },
) {
  const item = db.get<InventoryItemRow>('SELECT * FROM inventory_items WHERE id = ? AND store_id = ?', itemId, storeId)
  if (!item) throw notFound('Insumo não encontrado.')
  const balance = round(item.stock_qty + delta)
  if (balance < 0 && !opts.allowNegative)
    throw businessRule('NEGATIVE_STOCK', `Saldo insuficiente de ${item.name}. Saldo atual: ${item.stock_qty} ${item.unit}.`)
  db.update('inventory_items', itemId, { stock_qty: balance, updated_at: nowIso() })
  db.insert('stock_movements', {
    store_id: storeId,
    inventory_item_id: itemId,
    type,
    quantity: round(delta),
    balance_after: balance,
    unit_cost_cents: opts.unitCostCents ?? item.unit_cost_cents,
    reason: opts.reason ?? null,
    order_id: opts.orderId ?? null,
    user_id: opts.userId ?? null,
    created_at: nowIso(),
  })
  // Alerta de estoque mínimo/esgotado (RF-074): dispara apenas quando cruza o limite.
  if (delta < 0 && item.stock_qty > item.min_qty && balance <= item.min_qty) {
    enqueueEvent(storeId, balance <= 0 ? 'inventory.out_of_stock' : 'inventory.low_stock', { type: 'inventory_item', id: String(itemId) }, {
      name: item.name,
      balance,
      unit: item.unit,
      min: item.min_qty,
    })
  }
  return balance
}

/** Baixa de estoque na confirmação (RF-072). Retorna custo teórico total em centavos. */
export function commitOrderStock(storeId: number, orderId: string, allowNegative: boolean) {
  const lines = db.all<{ product_id: number; quantity: number }>(
    'SELECT product_id, quantity FROM order_items WHERE order_id = ? AND product_id IS NOT NULL',
    orderId,
  )
  const needs = inventoryNeeds(lines.map((l) => ({ productId: l.product_id, quantity: l.quantity })))
  let cost = 0
  for (const [itemId, qty] of needs) {
    const item = db.get<InventoryItemRow>('SELECT * FROM inventory_items WHERE id = ?', itemId)
    if (!item) continue
    cost += qty * item.unit_cost_cents
    move(storeId, itemId, 'OUT', -qty, { orderId, reason: 'Baixa por pedido', allowNegative })
  }
  return Math.round(cost)
}

/** Estorna somente o que foi efetivamente baixado para o pedido (§6.3 item 5). */
export function reverseOrderStock(storeId: number, orderId: string) {
  const moved = db.all<{ inventory_item_id: number; qty: number }>(
    `SELECT inventory_item_id, SUM(quantity) qty FROM stock_movements
     WHERE order_id = ? AND type IN ('OUT','REVERSAL') GROUP BY inventory_item_id`,
    orderId,
  )
  for (const m of moved) {
    if (m.qty < 0) move(storeId, m.inventory_item_id, 'REVERSAL', -m.qty, { orderId, reason: 'Estorno de pedido', allowNegative: true })
  }
}

/** Entrada, perda, ajuste e inventário exigem motivo e usuário (RF-073). */
export function manualMovement(
  actor: Actor,
  itemId: number,
  type: 'IN' | 'LOSS' | 'ADJUST' | 'INVENTORY',
  quantity: number,
  reason: string,
  unitCostCents?: number | null,
  allowNegative = false,
) {
  const item = db.get<InventoryItemRow>('SELECT * FROM inventory_items WHERE id = ? AND store_id = ?', itemId, actor.storeId)
  if (!item) throw notFound('Insumo não encontrado.')
  let delta = quantity
  if (type === 'LOSS') delta = -Math.abs(quantity)
  if (type === 'IN') delta = Math.abs(quantity)
  if (type === 'INVENTORY') delta = quantity - item.stock_qty // quantity = saldo contado
  if (type === 'IN' && unitCostCents != null && unitCostCents >= 0) {
    // Custo médio ponderado.
    const totalQty = Math.max(item.stock_qty, 0) + delta
    const avg = totalQty > 0 ? Math.round((Math.max(item.stock_qty, 0) * item.unit_cost_cents + delta * unitCostCents) / totalQty) : unitCostCents
    db.update('inventory_items', itemId, { unit_cost_cents: avg })
  }
  const balance = move(actor.storeId, itemId, type, delta, {
    reason,
    userId: actor.id ?? null,
    unitCostCents: unitCostCents ?? null,
    allowNegative,
  })
  audit(actor, `inventory.${type.toLowerCase()}`, 'inventory_item', itemId, { stock_qty: item.stock_qty }, { stock_qty: balance, reason })
  return balance
}
