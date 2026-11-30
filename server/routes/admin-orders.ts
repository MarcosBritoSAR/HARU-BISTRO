import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import {
  FULFILLMENTS,
  hasPermission,
  ORDER_STATUSES,
  PAYMENT_METHODS,
  PERMISSIONS,
  permissionForTarget,
  type OrderStatus,
  type Permission,
} from '../../shared/domain.ts'
import { config } from '../config.ts'
import { db, parseJson } from '../db.ts'
import { forbidden } from '../lib/errors.ts'
import { localRangeToUtc } from '../lib/time.ts'
import {
  addressSchema,
  cartItemSchema,
  cookieOptions,
  parse,
  requestMeta,
  requireStaff,
  STAFF_COOKIE,
  zDate,
  zRequired,
  zText,
} from '../http.ts'
import { audit } from '../services/audit.ts'
import { loginUser, revokeSession } from '../services/auth.ts'
import { bus } from '../services/bus.ts'
import {
  createOrder,
  editOrder,
  getOrderForStore,
  markPrinted,
  serializeOrder,
  toggleItemReady,
  transitionOrder,
  type OrderRow,
} from '../services/orders.ts'
import { getDefaultStoreId, getStore, storeOpenStatus } from '../services/store.ts'

function cardSummary(order: OrderRow) {
  const items = db.all<{ id: number; name: string; quantity: number; options: string; notes: string | null; ready: number; allergens: string }>(
    'SELECT id, name, quantity, options, notes, ready, allergens FROM order_items WHERE order_id = ? ORDER BY id',
    order.id,
  )
  const address = parseJson<{ district?: string; street?: string; number?: string } | null>(order.address, null)
  return {
    id: order.id,
    publicNumber: order.public_number,
    status: order.status,
    fulfillment: order.fulfillment,
    origin: order.origin,
    paymentMethod: order.payment_method,
    paymentStatus: order.payment_status,
    customerName: order.customer_name,
    totalCents: order.total_cents,
    changeForCents: order.change_for_cents,
    notes: order.notes,
    district: address?.district ?? null,
    addressLine: address ? `${address.street}, ${address.number}` : null,
    courierName: order.courier_name,
    problemReason: order.problem_reason,
    printCount: order.print_count,
    createdAt: order.created_at,
    promisedAt: order.promised_at,
    updatedAt: order.updated_at,
    version: order.version,
    items: items.map((i) => ({
      id: i.id,
      name: i.name,
      quantity: i.quantity,
      options: parseJson<{ name: string }[]>(i.options, []).map((o) => o.name),
      notes: i.notes,
      ready: !!i.ready,
      allergens: parseJson<string[]>(i.allergens, []),
    })),
  }
}

const manualOrderSchema = z.object({
  idempotencyKey: z.string().min(8).max(100),
  items: z.array(cartItemSchema).min(1).max(60),
  fulfillment: z.enum(FULFILLMENTS),
  address: addressSchema.nullish(),
  paymentMethod: z.enum(PAYMENT_METHODS),
  changeForCents: z.number().int().min(0).nullish(),
  couponCode: zText(40).nullish(),
  notes: zText(500).nullish(),
  customer: z.object({ name: zRequired(80, 'Nome'), phone: zRequired(30, 'Telefone') }),
  origin: z.enum(['PHONE', 'WHATSAPP', 'ADMIN']).default('PHONE'),
})

export async function adminOrderRoutes(app: FastifyInstance) {
  // ---------- Autenticação da equipe ----------
  app.post('/v1/admin/auth/login', async (req, reply) => {
    const body = parse(z.object({ email: z.string().trim().email('E-mail inválido.'), password: z.string().min(1, 'Informe a senha.').max(200) }), req.body)
    const { token, user } = loginUser(getDefaultStoreId(), body.email, body.password, requestMeta(req))
    reply.setCookie(STAFF_COOKIE, token, cookieOptions(config.sessionDays))
    return { id: user.id, name: user.name, role: user.role }
  })

  app.post('/v1/admin/auth/logout', async (req, reply) => {
    const token = req.cookies[STAFF_COOKIE]
    if (token) revokeSession(token)
    reply.clearCookie(STAFF_COOKIE, { path: '/' })
    return { ok: true }
  })

  app.get('/v1/admin/me', async (req) => {
    const { user } = requireStaff(req)
    const store = getStore(user.store_id)
    const permissions = (Object.keys(PERMISSIONS) as Permission[]).filter((p) => hasPermission(user.role, p))
    if (store.kitchen_can_accept === 0 && user.role === 'KITCHEN') permissions.splice(permissions.indexOf('orders.accept'), 1)
    return {
      user: { id: user.id, name: user.name, email: user.email, role: user.role },
      permissions,
      store: {
        name: store.name,
        paused: !!store.paused,
        pauseReason: store.pause_reason,
        extraMinutes: store.extra_minutes,
        status: storeOpenStatus(store),
        timezone: store.timezone,
      },
    }
  })

  const assertCan = (req: Parameters<typeof requireStaff>[0], to: OrderStatus) => {
    const permission = permissionForTarget(to)
    const ctx = requireStaff(req, permission)
    if (permission === 'orders.accept' && ctx.user.role === 'KITCHEN' && !getStore(ctx.user.store_id).kitchen_can_accept) throw forbidden()
    return ctx
  }

  // ---------- Fila operacional ----------
  app.get('/v1/admin/orders', async (req) => {
    const { user } = requireStaff(req, 'orders.view')
    const q = parse(
      z.object({
        scope: z.enum(['board', 'list']).default('list'),
        status: z.enum(ORDER_STATUSES).optional(),
        fulfillment: z.enum(FULFILLMENTS).optional(),
        search: zText(60).optional(),
        from: zDate.optional(),
        to: zDate.optional(),
        page: z.coerce.number().int().min(1).default(1),
      }),
      req.query,
    )
    const store = getStore(user.store_id)
    const where: string[] = ['store_id = ?']
    const params: unknown[] = [store.id]
    if (q.scope === 'board') {
      // Quadro: pedidos ativos + finalizados nas últimas 6 horas.
      where.push(`(status IN ('PENDING_ACCEPTANCE','CONFIRMED','IN_PREPARATION','READY','OUT_FOR_DELIVERY','READY_FOR_PICKUP','PROBLEM','PENDING_PAYMENT')
                  OR (status IN ('COMPLETED','CANCELLED','REFUSED') AND updated_at >= ?))`)
      params.push(new Date(Date.now() - 6 * 3_600_000).toISOString())
    }
    if (user.role === 'COURIER') {
      where.push(`(courier_id = ? OR (status = 'READY' AND fulfillment = 'DELIVERY'))`)
      params.push(user.id)
    }
    if (q.status) {
      where.push('status = ?')
      params.push(q.status)
    }
    if (q.fulfillment) {
      where.push('fulfillment = ?')
      params.push(q.fulfillment)
    }
    if (q.search) {
      const digits = q.search.replace(/\D/g, '')
      where.push('(public_number LIKE ? OR customer_name LIKE ?' + (digits.length >= 4 ? ' OR customer_phone LIKE ?' : '') + ')')
      params.push(`%${q.search.toUpperCase()}%`, `%${q.search}%`)
      if (digits.length >= 4) params.push(`%${digits}%`)
    }
    if (q.from && q.to) {
      const range = localRangeToUtc(q.from, q.to, store.timezone)
      where.push('created_at >= ? AND created_at < ?')
      params.push(range.start, range.end)
    }
    const limit = q.scope === 'board' ? 300 : 50
    const offset = q.scope === 'board' ? 0 : (q.page - 1) * limit
    const rows = db.all<OrderRow>(`SELECT * FROM orders WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT ? OFFSET ?`, ...params, limit, offset)
    const total = db.get<{ n: number }>(`SELECT COUNT(*) n FROM orders WHERE ${where.join(' AND ')}`, ...params)?.n ?? 0
    return { orders: rows.map(cardSummary), total, page: q.page, pageSize: limit }
  })

  app.get('/v1/admin/orders/:id', async (req) => {
    const { user } = requireStaff(req, 'orders.view')
    const { id } = req.params as { id: string }
    const order = getOrderForStore(user.store_id, id)
    if (user.role === 'COURIER' && order.courier_id !== user.id && order.status !== 'READY') throw forbidden()
    return serializeOrder(order, { internal: true })
  })

  app.post('/v1/admin/orders', async (req, reply) => {
    const { actor } = requireStaff(req, 'orders.create')
    const body = parse(manualOrderSchema, req.body)
    const { order, replayed } = await createOrder(actor, { ...body, customer: { ...body.customer } })
    reply.status(replayed ? 200 : 201)
    return serializeOrder(order, { internal: true })
  })

  app.post('/v1/admin/orders/:id/accept', async (req) => {
    const { actor } = assertCan(req, 'CONFIRMED')
    const { id } = req.params as { id: string }
    const body = parse(z.object({ version: z.number().int().optional() }), req.body)
    return serializeOrder(transitionOrder(actor, id, 'CONFIRMED', { expectedVersion: body.version }), { internal: true })
  })

  app.post('/v1/admin/orders/:id/refuse', async (req) => {
    const { actor } = assertCan(req, 'REFUSED')
    const { id } = req.params as { id: string }
    const body = parse(z.object({ reason: zRequired(200, 'Motivo') }), req.body)
    return serializeOrder(transitionOrder(actor, id, 'REFUSED', { reason: body.reason }), { internal: true })
  })

  app.post('/v1/admin/orders/:id/cancel', async (req) => {
    const { actor, user } = requireStaff(req, 'orders.cancel')
    const { id } = req.params as { id: string }
    const body = parse(z.object({ reason: zRequired(200, 'Motivo') }), req.body)
    const order = getOrderForStore(user.store_id, id)
    // Atendente: cancelamento limitado a pedidos ainda não em produção (§5.4 "Limitado").
    if (user.role === 'ATTENDANT' && !['PENDING_PAYMENT', 'PENDING_ACCEPTANCE', 'CONFIRMED'].includes(order.status))
      throw forbidden('Após o início do preparo, apenas o gerente pode cancelar.')
    if (order.payment_status === 'PAID' && !hasPermission(user.role, 'orders.refund'))
      throw forbidden('Pedido pago online: cancelamento com estorno exige gerente.')
    return serializeOrder(transitionOrder(actor, id, 'CANCELLED', { reason: body.reason }), { internal: true })
  })

  app.post('/v1/admin/orders/:id/status', async (req) => {
    const body = parse(
      z.object({
        to: z.enum(ORDER_STATUSES),
        reason: zText(200).optional(),
        courierId: z.number().int().positive().optional(),
        evidence: zText(300).optional(),
        version: z.number().int().optional(),
      }),
      req.body,
    )
    const { id } = req.params as { id: string }
    const { actor, user } = assertCan(req, body.to)
    const order = getOrderForStore(user.store_id, id)
    // Reabrir um status a partir de PROBLEM exige gerente e motivo (§5.3).
    if (order.status === 'PROBLEM') {
      requireStaff(req, 'orders.reopen')
      if (!body.reason?.trim()) throw forbidden('Informe o motivo para reabrir o pedido.')
    }
    return serializeOrder(
      transitionOrder(actor, id, body.to, { reason: body.reason, courierId: body.courierId, evidence: body.evidence, expectedVersion: body.version }),
      { internal: true },
    )
  })

  app.patch('/v1/admin/orders/:id', async (req) => {
    const { actor } = requireStaff(req, 'orders.cancel')
    const { id } = req.params as { id: string }
    const body = parse(z.object({ items: z.array(cartItemSchema).min(1).max(60), notes: zText(500).nullish(), reason: zRequired(200, 'Motivo') }), req.body)
    return serializeOrder(editOrder(actor, id, body), { internal: true })
  })

  app.post('/v1/admin/orders/:id/items/:itemId/ready', async (req) => {
    const { actor } = requireStaff(req, 'orders.production')
    const { id, itemId } = req.params as { id: string; itemId: string }
    const body = parse(z.object({ ready: z.boolean() }), req.body)
    toggleItemReady(actor, id, Number(itemId), body.ready)
    return { ok: true }
  })

  app.post('/v1/admin/orders/:id/print', async (req) => {
    const { actor } = requireStaff(req, 'orders.view')
    const { id } = req.params as { id: string }
    markPrinted(actor, id)
    return { ok: true }
  })

  app.get('/v1/admin/couriers', async (req) => {
    const { user } = requireStaff(req, 'orders.view')
    return db.all(`SELECT id, name FROM users WHERE store_id = ? AND active = 1 AND role IN ('COURIER','EXPEDITION','MANAGER') ORDER BY role = 'COURIER' DESC, name`, user.store_id)
  })

  // Pausar novos pedidos / tempo adicional em picos (RF-058, §1.4 modo de capacidade).
  app.post('/v1/admin/store/pause', async (req) => {
    const { actor, user } = requireStaff(req, 'store.pause')
    const body = parse(z.object({ paused: z.boolean(), reason: zText(160).nullish(), extraMinutes: z.number().int().min(0).max(240).optional() }), req.body)
    const store = getStore(user.store_id)
    const changes: Record<string, unknown> = { paused: body.paused ? 1 : 0, pause_reason: body.paused ? body.reason || null : null, updated_at: new Date().toISOString() }
    if (body.extraMinutes !== undefined) changes.extra_minutes = body.extraMinutes
    db.update('stores', store.id, changes)
    audit(actor, body.paused ? 'store.pause' : 'store.resume', 'store', store.id, { paused: store.paused, extra_minutes: store.extra_minutes }, changes)
    bus.publish({ type: 'store.updated', storeId: store.id })
    return { ok: true }
  })

  // Tempo real (SSE). O painel recarrega do banco ao receber avisos; também faz polling de segurança.
  app.get('/v1/admin/stream', async (req, reply) => {
    const { user } = requireStaff(req, 'orders.view')
    reply.hijack()
    const res = reply.raw
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    res.write(`event: ready\ndata: {}\n\n`)
    const unsubscribe = bus.subscribe((event) => {
      if (event.storeId !== user.store_id) return
      res.write(`event: change\ndata: ${JSON.stringify(event)}\n\n`)
    })
    const ping = setInterval(() => res.write(`: ping\n\n`), 25_000)
    req.raw.on('close', () => {
      clearInterval(ping)
      unsubscribe()
    })
  })
}
