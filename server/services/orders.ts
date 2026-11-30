import { randomUUID } from 'node:crypto'
import {
  canTransition,
  ONLINE_METHODS,
  REASON_REQUIRED,
  STATUS_LABEL,
  type Fulfillment,
  type OrderStatus,
  type PaymentMethod,
} from '../../shared/domain.ts'
import { db, parseJson, tx } from '../db.ts'
import { randomToken } from '../lib/crypto.ts'
import { AppError, businessRule, conflict, notFound } from '../lib/errors.ts'
import { nowIso } from '../lib/time.ts'
import { audit } from './audit.ts'
import { bus } from './bus.ts'
import { systemActor, type Actor } from './context.ts'
import { commitOrderStock, reverseOrderStock } from './inventory.ts'
import { enqueueEvent } from './outbox.ts'
import { createCharge, refundPayment, type PaymentRow } from './payments.ts'
import { normalizePhone, quote, type AddressInput, type CartLineInput } from './pricing.ts'
import { getStore, type StoreRow } from './store.ts'

export type OrderRow = {
  id: string
  store_id: number
  public_number: string
  seq: number
  tracking_token: string
  idempotency_key: string
  origin: string
  customer_id: number | null
  customer_name: string
  customer_phone: string
  fulfillment: Fulfillment
  status: OrderStatus
  payment_method: PaymentMethod
  payment_status: string
  subtotal_cents: number
  discount_cents: number
  delivery_fee_cents: number
  total_cents: number
  change_for_cents: number | null
  coupon_id: number | null
  coupon_code: string | null
  notes: string | null
  address: string | null
  zone_name: string | null
  estimated_min: number | null
  estimated_max: number | null
  promised_at: string | null
  courier_id: number | null
  courier_name: string | null
  stock_committed: number
  cost_cents: number | null
  cancel_reason: string | null
  problem_reason: string | null
  delivery_attempts: number
  delivery_evidence: string | null
  print_count: number
  version: number
  created_at: string
  updated_at: string
  confirmed_at: string | null
  preparation_started_at: string | null
  ready_at: string | null
  dispatched_at: string | null
  completed_at: string | null
  cancelled_at: string | null
}

export type CreateOrderInput = {
  idempotencyKey: string
  items: CartLineInput[]
  fulfillment: Fulfillment
  address?: AddressInput | null
  addressId?: number | null
  paymentMethod: PaymentMethod
  changeForCents?: number | null
  couponCode?: string | null
  notes?: string | null
  customer: { name: string; phone: string; email?: string | null }
  marketingConsent?: boolean
  origin?: 'WEB' | 'ADMIN' | 'PHONE' | 'WHATSAPP'
}

function loadOrder(orderId: string) {
  const order = db.get<OrderRow>('SELECT * FROM orders WHERE id = ?', orderId)
  if (!order) throw notFound('Pedido não encontrado.')
  return order
}

function addEvent(order: Pick<OrderRow, 'id'>, actor: Actor, type: string, from: string | null, to: string | null, reason?: string | null, data?: unknown) {
  db.insert('order_events', {
    order_id: order.id,
    type,
    from_status: from,
    to_status: to,
    actor_type: actor.type,
    actor_id: actor.id ?? null,
    actor_name: actor.name,
    reason: reason ?? null,
    data: data === undefined ? null : JSON.stringify(data),
    created_at: nowIso(),
  })
}

function eventData(order: OrderRow) {
  return {
    public_number: order.public_number,
    status: order.status,
    status_label: STATUS_LABEL[order.status],
    payment_status: order.payment_status,
    fulfillment: order.fulfillment,
    customer_name: order.customer_name,
    customer_phone: order.customer_phone,
    total_cents: order.total_cents,
    estimated_minutes: order.estimated_max,
    tracking_url_path: `/pedido/${order.tracking_token}`,
  }
}

function upsertCustomer(store: StoreRow, input: CreateOrderInput, phone: string, source: string) {
  const now = nowIso()
  const existing = db.get<{ id: number; marketing_consent: number }>(
    'SELECT id, marketing_consent FROM customers WHERE store_id = ? AND phone = ?',
    store.id,
    phone,
  )
  let customerId: number
  if (existing) {
    customerId = existing.id
    db.update('customers', existing.id, {
      name: input.customer.name.trim(),
      ...(input.customer.email ? { email: input.customer.email.trim().toLowerCase() } : {}),
      updated_at: now,
    })
  } else {
    customerId = db.insert('customers', {
      store_id: store.id,
      name: input.customer.name.trim(),
      phone,
      email: input.customer.email?.trim().toLowerCase() || null,
      marketing_consent: 0,
      created_at: now,
      updated_at: now,
    })
    // Consentimento transacional necessário à execução do pedido.
    db.insert('consents', {
      customer_id: customerId,
      type: 'TRANSACTIONAL',
      granted: 1,
      text_version: store.privacy_text_version,
      source,
      created_at: now,
    })
  }
  // Consentimento de marketing separado (RF-061): só registra quando muda.
  if (input.marketingConsent !== undefined) {
    const current = existing?.marketing_consent ?? 0
    if (Number(input.marketingConsent) !== current) {
      db.update('customers', customerId, { marketing_consent: input.marketingConsent ? 1 : 0 })
      db.insert('consents', {
        customer_id: customerId,
        type: 'MARKETING',
        granted: input.marketingConsent ? 1 : 0,
        text_version: store.privacy_text_version,
        source,
        created_at: now,
      })
    }
  }
  return customerId
}

function nextSequence(storeId: number) {
  const row = db.get<{ seq: number | null }>('SELECT MAX(seq) seq FROM orders WHERE store_id = ?', storeId)
  return (row?.seq ?? 0) + 1
}

/**
 * Cria o pedido (RF-031, RF-043). Idempotente por `idempotencyKey`: duplo clique ou retry
 * retornam o mesmo pedido, sem duplicar cobrança.
 */
export async function createOrder(actor: Actor, input: CreateOrderInput) {
  const store = getStore(actor.storeId)
  const existing = db.get<OrderRow>('SELECT * FROM orders WHERE store_id = ? AND idempotency_key = ?', store.id, input.idempotencyKey)
  if (existing) return { order: existing, replayed: true }

  const phone = normalizePhone(input.customer.phone)
  if (!phone) throw new AppError(400, 'INVALID_PHONE', 'Informe um telefone brasileiro válido com DDD.', { field: 'phone' })

  let address = input.address ?? null
  if (input.fulfillment === 'DELIVERY' && input.addressId && actor.type === 'CUSTOMER') {
    const saved = db.get<AddressInput & { customer_id: number }>(
      'SELECT street, number, complement, district, city, state, zip, reference, customer_id FROM addresses WHERE id = ? AND active = 1',
      input.addressId,
    )
    if (!saved || saved.customer_id !== actor.id) throw notFound('Endereço não encontrado.')
    address = saved
  }

  const q = quote(store, {
    items: input.items,
    fulfillment: input.fulfillment,
    address,
    couponCode: input.couponCode,
    customerPhone: phone,
    paymentMethod: input.paymentMethod,
  })
  if (!q.ok) {
    const first = q.issues[0]
    throw businessRule(first.code, first.message, { issues: q.issues })
  }

  const online = ONLINE_METHODS.includes(input.paymentMethod)
  if (input.paymentMethod === 'CASH' && input.changeForCents && input.changeForCents < q.totals.total)
    throw new AppError(400, 'INVALID_CHANGE', 'O valor para troco deve ser maior que o total do pedido.', { field: 'changeFor' })

  const orderId = randomUUID()
  let order: OrderRow
  try {
    order = tx(() => {
      const now = nowIso()
      const customerId = upsertCustomer(store, input, phone, input.origin ?? 'WEB')
      const seq = nextSequence(store.id)
      const status: OrderStatus = online ? 'PENDING_PAYMENT' : 'PENDING_ACCEPTANCE'
      db.insert('orders', {
        id: orderId,
        store_id: store.id,
        public_number: `H-${1000 + seq}`,
        seq,
        tracking_token: randomToken(18),
        idempotency_key: input.idempotencyKey,
        origin: input.origin ?? 'WEB',
        customer_id: customerId,
        customer_name: input.customer.name.trim(),
        customer_phone: phone,
        fulfillment: input.fulfillment,
        status,
        payment_method: input.paymentMethod,
        payment_status: online ? 'PENDING' : 'ON_DELIVERY',
        subtotal_cents: q.totals.subtotal,
        discount_cents: q.totals.discount,
        delivery_fee_cents: q.totals.deliveryFee,
        total_cents: q.totals.total,
        change_for_cents: input.paymentMethod === 'CASH' ? (input.changeForCents ?? null) : null,
        coupon_id: q.coupon?.id ?? null,
        coupon_code: q.coupon?.code ?? null,
        notes: input.notes?.trim().slice(0, 500) || null,
        address: input.fulfillment === 'DELIVERY' && address ? JSON.stringify(address) : null,
        zone_name: q.zone?.name ?? null,
        estimated_min: q.estimate.min,
        estimated_max: q.estimate.max,
        promised_at: new Date(Date.now() + q.estimate.max * 60_000).toISOString(),
        created_at: now,
        updated_at: now,
      })
      for (const line of q.lines) {
        db.insert('order_items', {
          order_id: orderId,
          product_id: line.productId,
          category_id: line.categoryId,
          name: line.name,
          unit_price_cents: line.unitPriceCents,
          options_price_cents: line.optionsPriceCents,
          quantity: line.quantity,
          total_cents: line.totalCents,
          options: JSON.stringify(line.options),
          allergens: JSON.stringify(line.allergens),
          notes: line.notes,
          unit_cost_cents: line.unitCostCents,
        })
      }
      // Reserva de estoque na criação: evita vender o mesmo último item duas vezes (§13.2 caso 1).
      const cost = commitOrderStock(store.id, orderId, !!store.allow_negative_stock)
      db.update('orders', orderId, { stock_committed: 1, cost_cents: cost })

      if (q.coupon) {
        db.insert('coupon_redemptions', {
          coupon_id: q.coupon.id,
          order_id: orderId,
          customer_phone: phone,
          discount_cents: q.totals.discount,
          status: 'RESERVED',
          created_at: now,
        })
      }
      const created = loadOrder(orderId)
      addEvent(created, actor, 'CREATED', null, status)
      enqueueEvent(store.id, 'order.created', { type: 'order', id: orderId, version: 1 }, eventData(created))
      audit(actor, 'order.create', 'order', orderId, undefined, { public_number: created.public_number, total: created.total_cents })
      return created
    })
  } catch (error) {
    // Corrida de idempotência: outra requisição com a mesma chave venceu.
    if (error instanceof Error && /UNIQUE constraint failed: orders\.store_id, orders\.idempotency_key/.test(error.message)) {
      const winner = db.get<OrderRow>('SELECT * FROM orders WHERE store_id = ? AND idempotency_key = ?', store.id, input.idempotencyKey)
      if (winner) return { order: winner, replayed: true }
    }
    throw error
  }

  if (online) {
    try {
      const paymentId = await createCharge(order.id, order.total_cents, input.paymentMethod, `Pedido ${order.public_number}`)
      tx(() => {
        addEvent(order, systemActor(store.id), 'PAYMENT_CREATED', null, null, null, { method: input.paymentMethod })
        const payment = db.get<PaymentRow>('SELECT * FROM payments WHERE id = ?', paymentId)!
        enqueueEvent(store.id, input.paymentMethod === 'PIX' ? 'payment.pix_created' : 'payment.created', { type: 'order', id: order.id, version: order.version }, {
          ...eventData(order),
          expires_at: payment.expires_at,
        })
      })
    } catch (error) {
      // Gateway indisponível: não marcar como pago; falha o pedido e libera reservas (§6.4).
      transitionInternal(systemActor(store.id), order.id, 'FAILED', 'Falha ao criar cobrança no gateway')
      throw new AppError(503, 'PAYMENT_GATEWAY_UNAVAILABLE', 'Pagamento online indisponível no momento. Escolha outra forma de pagamento.', {
        cause: error instanceof Error ? error.message : String(error),
      })
    }
  } else {
    maybeAutoAccept(store, order.id)
  }

  const fresh = loadOrder(order.id)
  bus.publish({ type: 'order.created', storeId: store.id, orderId: fresh.id, status: fresh.status, publicNumber: fresh.public_number })
  return { order: fresh, replayed: false }
}

function maybeAutoAccept(store: StoreRow, orderId: string) {
  if (!store.auto_accept) return
  const order = loadOrder(orderId)
  if (order.status === 'PENDING_ACCEPTANCE') transitionInternal(systemActor(store.id, 'Aceite automático'), orderId, 'CONFIRMED')
}

type TransitionOptions = { reason?: string | null; courierId?: number | null; expectedVersion?: number; evidence?: string | null }

/** Aplica efeitos colaterais de cada transição dentro de uma transação. */
function transitionInternal(actor: Actor, orderId: string, to: OrderStatus, reasonOrOpts?: string | TransitionOptions) {
  const opts: TransitionOptions = typeof reasonOrOpts === 'string' ? { reason: reasonOrOpts } : (reasonOrOpts ?? {})
  const refunds: PaymentRow[] = []
  const result = tx(() => {
    const order = loadOrder(orderId)
    if (opts.expectedVersion !== undefined && opts.expectedVersion !== order.version)
      throw conflict('VERSION_CONFLICT', 'Este pedido foi alterado por outra pessoa. Atualize a tela.', { version: order.version })
    if (order.status === to) return order
    if (!canTransition(order.status, to))
      throw businessRule('INVALID_TRANSITION', `Não é possível mudar de "${STATUS_LABEL[order.status]}" para "${STATUS_LABEL[to]}".`)
    const reason = opts.reason?.trim() || null
    if (REASON_REQUIRED.includes(to) && !reason) throw businessRule('REASON_REQUIRED', 'Informe o motivo.')
    if (to === 'OUT_FOR_DELIVERY' && order.fulfillment !== 'DELIVERY')
      throw businessRule('INVALID_TRANSITION', 'Pedido de retirada não sai para entrega.')
    if (to === 'READY_FOR_PICKUP' && order.fulfillment !== 'PICKUP')
      throw businessRule('INVALID_TRANSITION', 'Pedido de entrega não fica disponível para retirada.')
    if (to === 'COMPLETED' && order.payment_status === 'PENDING')
      throw businessRule('PAYMENT_PENDING', 'O pagamento deste pedido ainda está pendente.')

    const now = nowIso()
    const changes: Record<string, unknown> = { status: to, version: order.version + 1, updated_at: now }

    switch (to) {
      case 'CONFIRMED':
        changes.confirmed_at = now
        db.run(`UPDATE coupon_redemptions SET status = 'CONFIRMED' WHERE order_id = ? AND status = 'RESERVED'`, orderId)
        break
      case 'IN_PREPARATION':
        if (!order.preparation_started_at) changes.preparation_started_at = now
        changes.problem_reason = null
        break
      case 'READY':
        changes.ready_at = now
        db.run('UPDATE order_items SET ready = 1 WHERE order_id = ?', orderId)
        break
      case 'READY_FOR_PICKUP':
        if (!order.ready_at) changes.ready_at = now
        break
      case 'OUT_FOR_DELIVERY': {
        changes.dispatched_at = now
        changes.delivery_attempts = order.delivery_attempts + 1
        if (opts.courierId) {
          const courier = db.get<{ id: number; name: string }>(
            `SELECT id, name FROM users WHERE id = ? AND store_id = ? AND active = 1`,
            opts.courierId,
            order.store_id,
          )
          if (!courier) throw notFound('Entregador não encontrado.')
          changes.courier_id = courier.id
          changes.courier_name = courier.name
        }
        break
      }
      case 'COMPLETED':
        changes.completed_at = now
        if (opts.evidence) changes.delivery_evidence = opts.evidence.slice(0, 300)
        if (order.payment_status === 'ON_DELIVERY') changes.payment_status = 'PAID'
        break
      case 'PROBLEM':
        changes.problem_reason = reason
        break
      case 'CANCELLED':
      case 'REFUSED':
      case 'FAILED': {
        changes.cancelled_at = now
        changes.cancel_reason = reason
        if (order.stock_committed) {
          reverseOrderStock(order.store_id, orderId)
          changes.stock_committed = 0
        }
        db.run(`UPDATE coupon_redemptions SET status = 'RELEASED' WHERE order_id = ? AND status IN ('RESERVED','CONFIRMED')`, orderId)
        const payments = db.all<PaymentRow>('SELECT * FROM payments WHERE order_id = ?', orderId)
        for (const p of payments) {
          if (p.status === 'PAID') {
            db.update('payments', p.id, { status: 'REFUND_PENDING', updated_at: now })
            refunds.push(p)
            changes.payment_status = 'REFUND_PENDING'
          } else if (p.status === 'PENDING') {
            db.update('payments', p.id, { status: to === 'FAILED' ? 'EXPIRED' : 'FAILED', updated_at: now })
            changes.payment_status = to === 'FAILED' ? 'EXPIRED' : 'FAILED'
          }
        }
        if (order.payment_status === 'ON_DELIVERY') changes.payment_status = 'FAILED'
        break
      }
    }

    db.update('orders', orderId, changes)
    const updated = loadOrder(orderId)
    addEvent(updated, actor, 'STATUS_CHANGED', order.status, to, reason)
    const aggregate = { type: 'order', id: orderId, version: updated.version }
    enqueueEvent(order.store_id, 'order.status_changed', aggregate, { ...eventData(updated), previous_status: order.status, reason })
    if (to === 'CONFIRMED') enqueueEvent(order.store_id, 'order.confirmed', aggregate, eventData(updated))
    if (['CANCELLED', 'REFUSED', 'FAILED', 'PROBLEM'].includes(to) || actor.type === 'USER')
      audit(actor, `order.${to.toLowerCase()}`, 'order', orderId, { status: order.status }, { status: to, reason })
    return updated
  })

  bus.publish({ type: 'order.updated', storeId: result.store_id, orderId, status: result.status, publicNumber: result.public_number })

  // Estorno fora da transação (chamada externa).
  for (const payment of refunds) void processRefund(actor, payment)
  return result
}

async function processRefund(actor: Actor, payment: PaymentRow) {
  try {
    const ok = await refundPayment(payment)
    if (!ok) return
    tx(() => {
      const now = nowIso()
      db.update('payments', payment.id, { status: 'REFUNDED', refunded_at: now, updated_at: now })
      db.update('orders', payment.order_id, { payment_status: 'REFUNDED', updated_at: now })
      const order = loadOrder(payment.order_id)
      addEvent(order, actor, 'REFUNDED', null, null, null, { amount_cents: payment.amount_cents })
      enqueueEvent(order.store_id, 'payment.refunded', { type: 'order', id: order.id, version: order.version }, eventData(order))
      audit(actor, 'payment.refund', 'payment', payment.id, { status: 'REFUND_PENDING' }, { status: 'REFUNDED' })
    })
  } catch (error) {
    console.error('[refund] falhou, permanece REFUND_PENDING', error)
  }
}

export function transitionOrder(actor: Actor, orderId: string, to: OrderStatus, opts: TransitionOptions = {}) {
  const order = loadOrder(orderId)
  if (order.store_id !== actor.storeId) throw notFound('Pedido não encontrado.')
  return transitionInternal(actor, orderId, to, opts)
}

/** Cancelamento pelo cliente, respeitando a janela da política (§6.4). */
export function customerCancel(actor: Actor, order: OrderRow, reason: string) {
  const store = getStore(order.store_id)
  const allowedDirect = ['PENDING_PAYMENT', 'PENDING_ACCEPTANCE'].includes(order.status)
  const withinWindow =
    order.status === 'CONFIRMED' &&
    Date.now() - new Date(order.confirmed_at ?? order.created_at).getTime() <= store.customer_cancel_minutes * 60_000
  if (!allowedDirect && !withinWindow)
    throw businessRule(
      'CANCEL_NOT_ALLOWED',
      'Seu pedido já está em preparo. Fale com a loja para solicitar o cancelamento.',
    )
  return transitionInternal(actor, order.id, 'CANCELLED', reason || 'Cancelado pelo cliente')
}

export function markPrinted(actor: Actor, orderId: string) {
  const order = loadOrder(orderId)
  if (order.store_id !== actor.storeId) throw notFound('Pedido não encontrado.')
  db.update('orders', orderId, { print_count: order.print_count + 1 })
  addEvent(order, actor, order.print_count ? 'REPRINTED' : 'PRINTED', null, null)
}

export function toggleItemReady(actor: Actor, orderId: string, itemId: number, ready: boolean) {
  const order = loadOrder(orderId)
  if (order.store_id !== actor.storeId) throw notFound('Pedido não encontrado.')
  if (!['CONFIRMED', 'IN_PREPARATION', 'PROBLEM'].includes(order.status))
    throw businessRule('INVALID_STATE', 'Itens só podem ser marcados durante a produção.')
  const changed = db.run('UPDATE order_items SET ready = ? WHERE id = ? AND order_id = ?', ready ? 1 : 0, itemId, orderId).changes
  if (!changed) throw notFound('Item não encontrado.')
  bus.publish({ type: 'order.updated', storeId: order.store_id, orderId, status: order.status })
}

/**
 * Edição após confirmação (RF-046): recalcula total e estoque e gera histórico.
 * Para pedidos já pagos online, a edição de itens é bloqueada (exigiria cobrança/estorno parcial).
 */
export function editOrder(actor: Actor, orderId: string, input: { items: CartLineInput[]; notes?: string | null; reason: string }) {
  const order = loadOrder(orderId)
  if (order.store_id !== actor.storeId) throw notFound('Pedido não encontrado.')
  if (!['PENDING_ACCEPTANCE', 'CONFIRMED'].includes(order.status))
    throw businessRule('EDIT_NOT_ALLOWED', 'Só é possível editar pedidos antes do início do preparo.')
  if (order.payment_status === 'PAID' && ONLINE_METHODS.includes(order.payment_method))
    throw businessRule('EDIT_NOT_ALLOWED', 'Pedido pago online: cancele com estorno e crie um novo pedido.')
  if (!input.reason?.trim()) throw businessRule('REASON_REQUIRED', 'Informe o motivo da edição.')
  const store = getStore(order.store_id)
  const address = parseJson<AddressInput | null>(order.address, null)

  return tx(() => {
    // Desfaz a composição anterior antes de aplicar a nova (§6.3 item 4).
    if (order.stock_committed) reverseOrderStock(store.id, orderId)
    const q = quote({ ...store, paused: 0 }, {
      items: input.items,
      fulfillment: order.fulfillment,
      address,
      couponCode: order.coupon_code,
      customerPhone: null,
    })
    const blocking = q.issues.filter((i) => !['STORE_CLOSED', 'STORE_AT_CAPACITY', 'COUPON_INVALID'].includes(i.code))
    if (blocking.length) throw businessRule(blocking[0].code, blocking[0].message, { issues: blocking })
    const before = db.all('SELECT name, quantity, total_cents FROM order_items WHERE order_id = ?', orderId)
    db.run('DELETE FROM order_items WHERE order_id = ?', orderId)
    for (const line of q.lines) {
      db.insert('order_items', {
        order_id: orderId,
        product_id: line.productId,
        category_id: line.categoryId,
        name: line.name,
        unit_price_cents: line.unitPriceCents,
        options_price_cents: line.optionsPriceCents,
        quantity: line.quantity,
        total_cents: line.totalCents,
        options: JSON.stringify(line.options),
        allergens: JSON.stringify(line.allergens),
        notes: line.notes,
        unit_cost_cents: line.unitCostCents,
      })
    }
    const cost = commitOrderStock(store.id, orderId, !!store.allow_negative_stock)
    const discount = q.coupon ? q.totals.discount : 0
    const fee = order.delivery_fee_cents
    db.update('orders', orderId, {
      subtotal_cents: q.totals.subtotal,
      discount_cents: discount,
      total_cents: Math.max(0, q.totals.subtotal - discount + fee),
      notes: input.notes !== undefined ? input.notes?.trim() || null : order.notes,
      cost_cents: cost,
      stock_committed: 1,
      version: order.version + 1,
      updated_at: nowIso(),
    })
    const updated = loadOrder(orderId)
    addEvent(updated, actor, 'EDITED', null, null, input.reason, { before_total: order.total_cents, after_total: updated.total_cents })
    audit(actor, 'order.edit', 'order', orderId, { items: before, total: order.total_cents }, { items: q.lines.map((l) => ({ name: l.name, quantity: l.quantity, total_cents: l.totalCents })), total: updated.total_cents })
    enqueueEvent(store.id, 'order.updated', { type: 'order', id: orderId, version: updated.version }, eventData(updated))
    bus.publish({ type: 'order.updated', storeId: store.id, orderId, status: updated.status })
    return updated
  })
}

/**
 * Processa atualização de pagamento vinda do gateway (já com assinatura verificada).
 * Idempotente: o mesmo evento pode chegar várias vezes e fora de ordem (§7.3, §10.4).
 */
export function applyPaymentUpdate(provider: string, eventId: string, providerReference: string, status: 'approved' | 'declined' | 'expired', rawType?: string) {
  const firstTime = tx(() => {
    const seen = db.get('SELECT id FROM webhook_events WHERE provider = ? AND event_id = ?', provider, eventId)
    if (seen) return false
    db.insert('webhook_events', {
      provider,
      event_id: eventId,
      type: rawType ?? null,
      payload: JSON.stringify({ reference: providerReference, status }),
      received_at: nowIso(),
    })
    return true
  })
  if (!firstTime) return { duplicate: true }

  const payment = db.get<PaymentRow>('SELECT * FROM payments WHERE provider = ? AND provider_reference = ?', provider, providerReference)
  if (!payment) {
    db.run(`UPDATE webhook_events SET result = 'UNKNOWN_REFERENCE', processed_at = ? WHERE provider = ? AND event_id = ?`, nowIso(), provider, eventId)
    return { duplicate: false, ignored: true }
  }
  const order = loadOrder(payment.order_id)
  const actor: Actor = { type: 'PROVIDER', name: `Gateway ${provider}`, storeId: order.store_id }
  let result = 'NOOP'

  if (status === 'approved') {
    if (payment.status === 'PENDING' || payment.status === 'FAILED' || payment.status === 'EXPIRED') {
      const lateApproval = order.status !== 'PENDING_PAYMENT'
      tx(() => {
        const now = nowIso()
        db.update('payments', payment.id, { status: lateApproval ? 'REFUND_PENDING' : 'PAID', paid_at: now, updated_at: now })
        db.update('orders', order.id, { payment_status: lateApproval ? 'REFUND_PENDING' : 'PAID', updated_at: now })
        addEvent(order, actor, 'PAYMENT_APPROVED', null, null, lateApproval ? 'Pagamento aprovado após encerramento do pedido' : null)
        enqueueEvent(order.store_id, 'payment.approved', { type: 'order', id: order.id, version: order.version }, eventData(loadOrder(order.id)))
      })
      if (lateApproval) {
        // Pagamento aprovado depois de o pedido expirar/cancelar: estorna.
        void processRefund(actor, { ...payment, status: 'PAID' })
        result = 'LATE_APPROVAL_REFUND'
      } else {
        transitionInternal(actor, order.id, 'PENDING_ACCEPTANCE')
        maybeAutoAccept(getStore(order.store_id), order.id)
        result = 'APPROVED'
      }
    }
  } else if (payment.status === 'PENDING') {
    tx(() => {
      db.update('payments', payment.id, { status: status === 'expired' ? 'EXPIRED' : 'FAILED', updated_at: nowIso() })
      addEvent(order, actor, status === 'expired' ? 'PAYMENT_EXPIRED' : 'PAYMENT_DECLINED', null, null)
      enqueueEvent(order.store_id, 'payment.failed', { type: 'order', id: order.id, version: order.version }, { ...eventData(order), reason: status })
    })
    if (order.status === 'PENDING_PAYMENT')
      transitionInternal(actor, order.id, 'FAILED', status === 'expired' ? 'Pagamento expirado' : 'Pagamento recusado')
    result = status.toUpperCase()
  }
  db.run(`UPDATE webhook_events SET result = ?, processed_at = ? WHERE provider = ? AND event_id = ?`, result, nowIso(), provider, eventId)
  bus.publish({ type: 'order.updated', storeId: order.store_id, orderId: order.id })
  return { duplicate: false, result }
}

/** Job: expira cobranças Pix vencidas. */
export function expirePendingPayments() {
  const expired = db.all<PaymentRow>(`SELECT * FROM payments WHERE status = 'PENDING' AND expires_at IS NOT NULL AND expires_at < ?`, nowIso())
  for (const p of expired) {
    applyPaymentUpdate(p.provider, `expire_${p.id}`, p.provider_reference, 'expired', 'internal.expiration')
  }
  return expired.length
}

// ---------- Leitura ----------

export function serializeOrder(order: OrderRow, opts: { internal: boolean }) {
  const items = db.all<{
    id: number
    product_id: number | null
    name: string
    unit_price_cents: number
    options_price_cents: number
    quantity: number
    total_cents: number
    options: string
    allergens: string
    notes: string | null
    ready: number
  }>('SELECT * FROM order_items WHERE order_id = ? ORDER BY id', order.id)
  const events = db.all<{ type: string; from_status: string | null; to_status: string | null; actor_type: string; actor_name: string | null; reason: string | null; created_at: string }>(
    'SELECT type, from_status, to_status, actor_type, actor_name, reason, created_at FROM order_events WHERE order_id = ? ORDER BY id',
    order.id,
  )
  const payment = db.get<PaymentRow>('SELECT * FROM payments WHERE order_id = ? ORDER BY created_at DESC LIMIT 1', order.id)
  const store = getStore(order.store_id)
  const cancellableByCustomer =
    ['PENDING_PAYMENT', 'PENDING_ACCEPTANCE'].includes(order.status) ||
    (order.status === 'CONFIRMED' &&
      Date.now() - new Date(order.confirmed_at ?? order.created_at).getTime() <= store.customer_cancel_minutes * 60_000)

  return {
    id: order.id,
    publicNumber: order.public_number,
    trackingToken: order.tracking_token,
    status: order.status,
    statusLabel: STATUS_LABEL[order.status],
    origin: order.origin,
    fulfillment: order.fulfillment,
    paymentMethod: order.payment_method,
    paymentStatus: order.payment_status,
    customer: { id: order.customer_id, name: order.customer_name, phone: order.customer_phone },
    address: parseJson<AddressInput | null>(order.address, null),
    zoneName: order.zone_name,
    notes: order.notes,
    changeForCents: order.change_for_cents,
    couponCode: order.coupon_code,
    totals: {
      subtotal: order.subtotal_cents,
      discount: order.discount_cents,
      deliveryFee: order.delivery_fee_cents,
      total: order.total_cents,
    },
    estimate: { min: order.estimated_min, max: order.estimated_max, promisedAt: order.promised_at },
    courierName: order.courier_name,
    cancelReason: order.cancel_reason,
    problemReason: order.problem_reason,
    cancellableByCustomer,
    items: items.map((i) => ({
      id: i.id,
      productId: i.product_id,
      name: i.name,
      quantity: i.quantity,
      unitPriceCents: i.unit_price_cents,
      optionsPriceCents: i.options_price_cents,
      totalCents: i.total_cents,
      options: parseJson<{ groupName: string; optionId: number; name: string; priceCents: number }[]>(i.options, []),
      allergens: parseJson<string[]>(i.allergens, []),
      notes: i.notes,
      ready: !!i.ready,
    })),
    timeline: events
      .filter((e) => opts.internal || e.type === 'STATUS_CHANGED' || e.type === 'CREATED' || e.type === 'PAYMENT_APPROVED' || e.type === 'REFUNDED')
      .map((e) => ({
        type: e.type,
        from: e.from_status,
        to: e.to_status,
        actor: opts.internal ? e.actor_name : e.actor_type === 'CUSTOMER' || e.actor_type === 'GUEST' ? 'Você' : 'Loja',
        reason: opts.internal || e.to_status === 'CANCELLED' || e.to_status === 'REFUSED' ? e.reason : null,
        at: e.created_at,
      })),
    payment: payment
      ? {
          id: payment.id,
          method: payment.method,
          status: payment.status,
          amountCents: payment.amount_cents,
          pixCode: payment.status === 'PENDING' ? payment.pix_code : null,
          expiresAt: payment.expires_at,
          paidAt: payment.paid_at,
          provider: payment.provider,
        }
      : null,
    ...(opts.internal
      ? {
          printCount: order.print_count,
          costCents: order.cost_cents,
          deliveryAttempts: order.delivery_attempts,
          deliveryEvidence: order.delivery_evidence,
          version: order.version,
        }
      : {}),
    createdAt: order.created_at,
    updatedAt: order.updated_at,
    confirmedAt: order.confirmed_at,
    readyAt: order.ready_at,
    dispatchedAt: order.dispatched_at,
    completedAt: order.completed_at,
    cancelledAt: order.cancelled_at,
  }
}

export function getOrderForStore(storeId: number, orderId: string) {
  const order = db.get<OrderRow>('SELECT * FROM orders WHERE id = ? AND store_id = ?', orderId, storeId)
  if (!order) throw notFound('Pedido não encontrado.')
  return order
}

export function getOrderByToken(token: string) {
  const order = db.get<OrderRow>('SELECT * FROM orders WHERE tracking_token = ?', token)
  if (!order) throw notFound('Pedido não encontrado.')
  return order
}
