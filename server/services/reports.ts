import { PAYMENT_METHOD_LABEL, STATUS_LABEL, type OrderStatus, type PaymentMethod } from '../../shared/domain.ts'
import { db } from '../db.ts'
import { localParts, localRangeToUtc } from '../lib/time.ts'
import type { StoreRow } from './store.ts'

// Definições (DOCUMENT.md §12) — todas declaradas na resposta para exibição no painel.
export const METRIC_DEFINITIONS = {
  validOrders: 'Pedidos confirmados pela operação (inclui em andamento e concluídos; exclui cancelados, recusados, falhos e aguardando pagamento).',
  gross: 'Faturamento bruto: soma dos itens (preço congelado × quantidade) dos pedidos válidos, antes de descontos e taxa de entrega.',
  discounts: 'Cupons e abatimentos aplicados nos pedidos válidos.',
  deliveryFees: 'Taxa de entrega cobrada do cliente nos pedidos válidos (não é receita líquida automaticamente).',
  received: 'Valor efetivamente recebido: pagamentos online aprovados + pagamentos na entrega de pedidos concluídos (exclui reembolsados).',
  ticket: 'Ticket médio = (faturamento bruto − descontos) ÷ pedidos concluídos, considerando apenas pedidos concluídos.',
  cmv: 'CMV teórico: custo dos insumos pela ficha técnica no momento da venda (ou custo cadastrado no produto).',
  margin: 'Margem de contribuição = receita de produtos + taxa de entrega − CMV teórico. Taxas de pagamento e custo variável de entrega não estão configurados e não foram descontados.',
  cycle: 'Tempo de ciclo: da criação do pedido até a conclusão (média dos concluídos).',
}

type OrderAgg = {
  id: string
  status: OrderStatus
  fulfillment: string
  payment_method: PaymentMethod
  payment_status: string
  subtotal_cents: number
  discount_cents: number
  delivery_fee_cents: number
  total_cents: number
  cost_cents: number | null
  customer_phone: string
  cancel_reason: string | null
  origin: string
  created_at: string
  confirmed_at: string | null
  ready_at: string | null
  completed_at: string | null
  promised_at: string | null
}

const INVALID: OrderStatus[] = ['CANCELLED', 'REFUSED', 'FAILED', 'PENDING_PAYMENT', 'DRAFT', 'PENDING_ACCEPTANCE']

export function salesReport(store: StoreRow, from: string, to: string) {
  const range = localRangeToUtc(from, to, store.timezone)
  const orders = db.all<OrderAgg>(
    `SELECT id, status, fulfillment, payment_method, payment_status, subtotal_cents, discount_cents, delivery_fee_cents,
            total_cents, cost_cents, customer_phone, cancel_reason, origin, created_at, confirmed_at, ready_at, completed_at, promised_at
     FROM orders WHERE store_id = ? AND created_at >= ? AND created_at < ?`,
    store.id,
    range.start,
    range.end,
  )
  const valid = orders.filter((o) => !INVALID.includes(o.status))
  const completed = orders.filter((o) => o.status === 'COMPLETED')
  const cancelled = orders.filter((o) => ['CANCELLED', 'REFUSED'].includes(o.status))
  const sum = (list: OrderAgg[], fn: (o: OrderAgg) => number) => list.reduce((s, o) => s + fn(o), 0)

  const gross = sum(valid, (o) => o.subtotal_cents)
  const discounts = sum(valid, (o) => o.discount_cents)
  const deliveryFees = sum(valid, (o) => o.delivery_fee_cents)
  const received = sum(
    orders.filter((o) => o.payment_status === 'PAID'),
    (o) => o.total_cents,
  )
  const cmv = sum(valid, (o) => o.cost_cents ?? 0)
  const productRevenue = gross - discounts
  const completedRevenue = sum(completed, (o) => o.subtotal_cents - o.discount_cents)
  const minutes = (a: string, b: string) => (new Date(b).getTime() - new Date(a).getTime()) / 60_000
  const cycleTimes = completed.filter((o) => o.completed_at).map((o) => minutes(o.created_at, o.completed_at!))
  const prepTimes = valid.filter((o) => o.confirmed_at && o.ready_at).map((o) => minutes(o.confirmed_at!, o.ready_at!))
  const avg = (list: number[]) => (list.length ? Math.round(list.reduce((a, b) => a + b, 0) / list.length) : null)
  const late = completed.filter((o) => o.promised_at && o.completed_at && o.completed_at > o.promised_at).length

  // Série por dia e por hora (fuso da loja).
  const byDay = new Map<string, { date: string; orders: number; revenue: number }>()
  const byHour = Array.from({ length: 24 }, (_, hour) => ({ hour, orders: 0, revenue: 0 }))
  for (const o of valid) {
    const local = localParts(new Date(o.created_at), store.timezone)
    const day = byDay.get(local.date) ?? { date: local.date, orders: 0, revenue: 0 }
    day.orders++
    day.revenue += o.subtotal_cents - o.discount_cents
    byDay.set(local.date, day)
    byHour[local.hour].orders++
    byHour[local.hour].revenue += o.subtotal_cents - o.discount_cents
  }
  const days: { date: string; orders: number; revenue: number }[] = []
  for (let d = new Date(`${from}T12:00:00Z`); d <= new Date(`${to}T12:00:00Z`); d = new Date(d.getTime() + 86_400_000)) {
    const key = d.toISOString().slice(0, 10)
    days.push(byDay.get(key) ?? { date: key, orders: 0, revenue: 0 })
  }

  const group = <K extends string>(list: OrderAgg[], key: (o: OrderAgg) => K) => {
    const map = new Map<K, { key: K; orders: number; total: number }>()
    for (const o of list) {
      const k = key(o)
      const g = map.get(k) ?? { key: k, orders: 0, total: 0 }
      g.orders++
      g.total += o.total_cents
      map.set(k, g)
    }
    return [...map.values()].sort((a, b) => b.orders - a.orders)
  }

  // Ranking de produtos e categorias (RF-065).
  const validIds = valid.map((o) => o.id)
  let products: { productId: number | null; name: string; quantity: number; revenue: number; cost: number | null; margin: number | null }[] = []
  let categories: { name: string; quantity: number; revenue: number }[] = []
  if (validIds.length) {
    const marks = validIds.map(() => '?').join(',')
    products = db
      .all<{ product_id: number | null; name: string; quantity: number; revenue: number; cost: number | null; missing_cost: number }>(
        `SELECT product_id, name, SUM(quantity) quantity, SUM(total_cents) revenue,
                SUM(unit_cost_cents * quantity) cost, SUM(CASE WHEN unit_cost_cents IS NULL THEN 1 ELSE 0 END) missing_cost
         FROM order_items WHERE order_id IN (${marks}) GROUP BY product_id, name ORDER BY quantity DESC`,
        ...validIds,
      )
      .map((p) => ({
        productId: p.product_id,
        name: p.name,
        quantity: p.quantity,
        revenue: p.revenue,
        cost: p.missing_cost ? null : p.cost,
        margin: p.missing_cost || p.cost == null ? null : p.revenue - p.cost,
      }))
    categories = db.all<{ name: string; quantity: number; revenue: number }>(
      `SELECT COALESCE(c.name, 'Sem categoria') name, SUM(i.quantity) quantity, SUM(i.total_cents) revenue
       FROM order_items i LEFT JOIN categories c ON c.id = i.category_id
       WHERE i.order_id IN (${marks}) GROUP BY c.name ORDER BY revenue DESC`,
      ...validIds,
    )
  }

  const phones = new Map<string, number>()
  for (const o of valid) phones.set(o.customer_phone, (phones.get(o.customer_phone) ?? 0) + 1)

  return {
    period: { from, to, timezone: store.timezone },
    definitions: METRIC_DEFINITIONS,
    summary: {
      totalOrders: orders.length,
      validOrders: valid.length,
      completedOrders: completed.length,
      cancelledOrders: cancelled.length,
      cancellationRate: orders.length ? cancelled.length / orders.length : 0,
      gross,
      discounts,
      deliveryFees,
      productRevenue,
      received,
      ticket: completed.length ? Math.round(completedRevenue / completed.length) : 0,
      cmv,
      margin: productRevenue + deliveryFees - cmv,
      avgCycleMinutes: avg(cycleTimes),
      avgPrepMinutes: avg(prepTimes),
      lateOrders: late,
      customers: phones.size,
      recurringCustomers: [...phones.values()].filter((n) => n > 1).length,
    },
    byDay: days,
    byHour,
    byPaymentMethod: group(valid, (o) => o.payment_method).map((g) => ({ ...g, label: PAYMENT_METHOD_LABEL[g.key] })),
    byFulfillment: group(valid, (o) => o.fulfillment as string).map((g) => ({ ...g, label: g.key === 'DELIVERY' ? 'Entrega' : 'Retirada' })),
    byStatus: group(orders, (o) => o.status).map((g) => ({ ...g, label: STATUS_LABEL[g.key] })),
    cancellationsByReason: group(cancelled, (o) => o.cancel_reason ?? 'Sem motivo').map((g) => ({ reason: g.key, orders: g.orders, total: g.total })),
    paymentIssues: orders.filter((o) => o.payment_status === 'REFUND_PENDING').length,
    products,
    categories,
  }
}

const csvCell = (v: unknown) => {
  const s = v == null ? '' : String(v)
  // Evita injeção de fórmulas em planilhas.
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s
  return /[",;\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

/** Exportação com minimização de dados (RF-066): telefone mascarado. */
export function ordersCsv(store: StoreRow, from: string, to: string) {
  const range = localRangeToUtc(from, to, store.timezone)
  const rows = db.all<Record<string, unknown>>(
    `SELECT public_number, created_at, status, fulfillment, payment_method, payment_status, subtotal_cents, discount_cents,
            delivery_fee_cents, total_cents, cost_cents, coupon_code, zone_name, customer_name, customer_phone, cancel_reason
     FROM orders WHERE store_id = ? AND created_at >= ? AND created_at < ? ORDER BY created_at`,
    store.id,
    range.start,
    range.end,
  )
  const money = (v: unknown) => (typeof v === 'number' ? (v / 100).toFixed(2).replace('.', ',') : '')
  const header = ['Pedido', 'Data (local)', 'Status', 'Modalidade', 'Pagamento', 'Status pagamento', 'Subtotal', 'Desconto', 'Taxa entrega', 'Total', 'CMV teórico', 'Cupom', 'Zona', 'Cliente', 'Telefone', 'Motivo cancelamento']
  const lines = rows.map((r) => {
    const local = localParts(new Date(String(r.created_at)), store.timezone)
    const phone = String(r.customer_phone ?? '')
    return [
      r.public_number,
      `${local.date} ${local.time}`,
      STATUS_LABEL[r.status as OrderStatus],
      r.fulfillment === 'DELIVERY' ? 'Entrega' : 'Retirada',
      PAYMENT_METHOD_LABEL[r.payment_method as PaymentMethod],
      r.payment_status,
      money(r.subtotal_cents),
      money(r.discount_cents),
      money(r.delivery_fee_cents),
      money(r.total_cents),
      money(r.cost_cents),
      r.coupon_code,
      r.zone_name,
      String(r.customer_name ?? '').split(' ')[0],
      phone ? `${phone.slice(0, 5)}*****${phone.slice(-2)}` : '',
      r.cancel_reason,
    ]
      .map(csvCell)
      .join(';')
  })
  return '﻿' + [header.join(';'), ...lines].join('\r\n')
}
