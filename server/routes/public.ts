import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { FULFILLMENTS, PAYMENT_METHODS } from '../../shared/domain.ts'
import { config } from '../config.ts'
import { db } from '../db.ts'
import { badRequest, notFound, unauthorized } from '../lib/errors.ts'
import { rateLimit } from '../lib/ratelimit.ts'
import { nowIso } from '../lib/time.ts'
import {
  addressSchema,
  cartItemSchema,
  CUSTOMER_COOKIE,
  cookieOptions,
  customerUser,
  parse,
  publicActor,
  requestMeta,
  zRequired,
  zText,
} from '../http.ts'
import { audit } from '../services/audit.ts'
import { requestOtp, revokeSession, verifyOtp } from '../services/auth.ts'
import { publicCatalog } from '../services/catalog.ts'
import { createOrder, customerCancel, getOrderByToken, serializeOrder } from '../services/orders.ts'
import { getMedia } from '../services/media.ts'
import { buildMockWebhook, pixQrDataUrl, type PaymentRow } from '../services/payments.ts'
import { quote } from '../services/pricing.ts'
import { getDefaultStoreId, getStore, publicStore } from '../services/store.ts'

const quoteSchema = z.object({
  items: z.array(cartItemSchema).max(60),
  fulfillment: z.enum(FULFILLMENTS),
  address: addressSchema.nullish(),
  addressId: z.number().int().positive().nullish(),
  couponCode: zText(40).nullish(),
  customerPhone: zText(30).nullish(),
  paymentMethod: z.enum(PAYMENT_METHODS).nullish(),
})

const orderSchema = z.object({
  idempotencyKey: z.string().min(8).max(100),
  items: z.array(cartItemSchema).min(1, 'Seu carrinho está vazio.').max(60),
  fulfillment: z.enum(FULFILLMENTS),
  address: addressSchema.nullish(),
  addressId: z.number().int().positive().nullish(),
  saveAddress: z.boolean().optional(),
  paymentMethod: z.enum(PAYMENT_METHODS),
  changeForCents: z.number().int().min(0).max(10_000_000).nullish(),
  couponCode: zText(40).nullish(),
  notes: zText(500, 'Observação').nullish(),
  customer: z.object({
    name: zRequired(80, 'Nome').min(2, 'Informe seu nome.'),
    phone: zRequired(30, 'Telefone'),
    email: z.string().trim().email('E-mail inválido.').max(120).nullish().or(z.literal('')),
  }),
  marketingConsent: z.boolean().optional(),
  acceptTerms: z.literal(true, { message: 'É necessário aceitar os termos para concluir o pedido.' }),
})

export async function publicRoutes(app: FastifyInstance) {
  app.get('/v1/storefront', async () => publicStore(getStore(getDefaultStoreId())))

  app.get('/v1/catalog', async () => publicCatalog(getStore(getDefaultStoreId())))

  // Imagens guardadas no banco. O id muda a cada envio, então o cache pode ser longo.
  app.get('/media/:id', async (req, reply) => {
    const { id } = req.params as { id: string }
    const media = getMedia(id)
    if (!media) return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Imagem não encontrada.', request_id: req.id } })
    return reply
      .header('content-type', media.mime)
      .header('cache-control', 'public, max-age=31536000, immutable')
      .header('etag', `"${media.sha256}"`)
      .header('content-security-policy', "default-src 'none'")
      .send(Buffer.from(media.data))
  })

  app.post('/v1/checkout/quote', async (req) => {
    rateLimit(`quote:${req.ip}`, 120, 60_000)
    const body = parse(quoteSchema, req.body)
    const store = getStore(getDefaultStoreId())
    const customer = customerUser(req)
    let address = body.address ?? null
    if (body.addressId && customer) {
      address = db.get('SELECT street, number, complement, district, city, state, zip, reference FROM addresses WHERE id = ? AND customer_id = ? AND active = 1', body.addressId, customer.id) ?? null
    }
    return quote(store, { ...body, address, customerPhone: body.customerPhone ?? customer?.phone ?? null })
  })

  app.post('/v1/orders', async (req, reply) => {
    rateLimit(`order:${req.ip}`, 15, 60_000)
    const body = parse(orderSchema, req.body)
    const actor = publicActor(req)
    if (body.fulfillment === 'DELIVERY' && !body.address && !body.addressId)
      throw badRequest('ADDRESS_REQUIRED', 'Informe o endereço de entrega.', { field: 'address' })
    const { order, replayed } = await createOrder(actor, {
      ...body,
      customer: { ...body.customer, email: body.customer.email || null },
      origin: 'WEB',
    })
    // Salva endereço do cliente autenticado (RF-025).
    if (!replayed && actor.type === 'CUSTOMER' && body.saveAddress && body.address && actor.id) {
      const a = body.address
      const exists = db.get(
        'SELECT id FROM addresses WHERE customer_id = ? AND active = 1 AND zip = ? AND number = ? AND street = ?',
        actor.id,
        a.zip,
        a.number,
        a.street,
      )
      if (!exists)
        db.insert('addresses', { customer_id: actor.id, label: 'Endereço', ...a, complement: a.complement ?? null, reference: a.reference ?? null, created_at: nowIso() })
    }
    reply.status(replayed ? 200 : 201)
    return serializeOrder(order, { internal: false })
  })

  // Acompanhamento por token não enumerável (§11.3 proteção contra enumeração).
  app.get('/v1/orders/track/:token', async (req) => {
    rateLimit(`track:${req.ip}`, 240, 60_000)
    const { token } = req.params as { token: string }
    const order = getOrderByToken(token)
    const data = serializeOrder(order, { internal: false })
    const store = getStore(order.store_id)
    const pixQr = data.payment?.pixCode ? await pixQrDataUrl(data.payment.pixCode) : null
    return {
      ...data,
      payment: data.payment ? { ...data.payment, pixQr } : null,
      store: { name: store.name, phone: store.phone, whatsapp: store.whatsapp, address: store.address },
      simulatePayments: data.payment?.provider === 'mock' && !config.isProd,
    }
  })

  app.post('/v1/orders/track/:token/cancel', async (req) => {
    const { token } = req.params as { token: string }
    const body = parse(z.object({ reason: zText(200).optional() }), req.body)
    const order = getOrderByToken(token)
    const actor = publicActor(req)
    const updated = customerCancel({ ...actor, storeId: order.store_id }, order, body.reason ? `Cliente: ${body.reason}` : 'Cancelado pelo cliente')
    return serializeOrder(updated, { internal: false })
  })

  // Homologação: simula o webhook do gateway (mesmo caminho de código do webhook real, com assinatura).
  app.post('/v1/orders/track/:token/simulate-payment', async (req) => {
    if (config.isProd) throw notFound()
    const { token } = req.params as { token: string }
    const { result } = parse(z.object({ result: z.enum(['approved', 'declined']) }), req.body)
    const order = getOrderByToken(token)
    const payment = db.get<PaymentRow>(`SELECT * FROM payments WHERE order_id = ? AND provider = 'mock' ORDER BY created_at DESC LIMIT 1`, order.id)
    if (!payment) throw notFound('Cobrança não encontrada.')
    const hook = buildMockWebhook(payment.provider_reference, result)
    const response = await app.inject({
      method: 'POST',
      url: '/v1/webhooks/payments/mock',
      headers: { 'content-type': 'application/json', 'x-signature': hook.signature },
      payload: hook.body,
    })
    return { ok: response.statusCode < 300 }
  })

  // ---------- Cliente: autenticação por OTP ----------
  app.post('/v1/auth/otp/request', async (req) => {
    const { phone } = parse(z.object({ phone: zRequired(30, 'Telefone') }), req.body)
    const result = requestOtp(getDefaultStoreId(), phone, requestMeta(req))
    return { ok: true, phone: result.phone, devCode: result.devCode }
  })

  app.post('/v1/auth/otp/verify', async (req, reply) => {
    const body = parse(z.object({ phone: zRequired(30, 'Telefone'), code: z.string().regex(/^\d{6}$/, 'Código deve ter 6 dígitos.'), name: zText(80).optional() }), req.body)
    const { token, customer } = verifyOtp(getDefaultStoreId(), body.phone, body.code, body.name, requestMeta(req))
    reply.setCookie(CUSTOMER_COOKIE, token, cookieOptions(config.customerSessionDays))
    return { id: customer.id, name: customer.name, phone: customer.phone }
  })

  app.post('/v1/auth/logout', async (req, reply) => {
    const token = req.cookies[CUSTOMER_COOKIE]
    if (token) revokeSession(token)
    reply.clearCookie(CUSTOMER_COOKIE, { path: '/' })
    return { ok: true }
  })

  const requireCustomer = (req: Parameters<typeof customerUser>[0]) => {
    const customer = customerUser(req)
    if (!customer) throw unauthorized('Entre com seu telefone para continuar.')
    return customer
  }

  app.get('/v1/me', async (req) => {
    const customer = customerUser(req)
    if (!customer) return { customer: null }
    const addresses = db.all('SELECT id, label, street, number, complement, district, city, state, zip, reference FROM addresses WHERE customer_id = ? AND active = 1 ORDER BY id DESC', customer.id)
    return {
      customer: {
        id: customer.id,
        name: customer.name,
        phone: customer.phone,
        email: customer.email,
        marketingConsent: !!customer.marketing_consent,
      },
      addresses,
    }
  })

  app.patch('/v1/me', async (req) => {
    const customer = requireCustomer(req)
    const body = parse(
      z.object({
        name: zRequired(80, 'Nome').optional(),
        email: z.string().trim().email('E-mail inválido.').max(120).nullish().or(z.literal('')),
        marketingConsent: z.boolean().optional(),
      }),
      req.body,
    )
    const store = getStore(customer.store_id)
    const changes: Record<string, unknown> = { updated_at: nowIso() }
    if (body.name) changes.name = body.name
    if (body.email !== undefined) changes.email = body.email || null
    if (body.marketingConsent !== undefined && Number(body.marketingConsent) !== customer.marketing_consent) {
      changes.marketing_consent = body.marketingConsent ? 1 : 0
      db.insert('consents', {
        customer_id: customer.id,
        type: 'MARKETING',
        granted: body.marketingConsent ? 1 : 0,
        text_version: store.privacy_text_version,
        source: 'ACCOUNT',
        created_at: nowIso(),
      })
    }
    db.update('customers', customer.id, changes)
    return { ok: true }
  })

  app.get('/v1/me/orders', async (req) => {
    const customer = requireCustomer(req)
    return db.all(
      `SELECT id, public_number publicNumber, tracking_token trackingToken, status, total_cents totalCents, fulfillment, created_at createdAt,
              (SELECT GROUP_CONCAT(quantity || 'x ' || name, ', ') FROM order_items WHERE order_id = orders.id) summary
       FROM orders WHERE customer_id = ? ORDER BY created_at DESC LIMIT 50`,
      customer.id,
    )
  })

  app.post('/v1/me/addresses', async (req) => {
    const customer = requireCustomer(req)
    const body = parse(addressSchema.extend({ label: zText(30).nullish() }), req.body)
    const id = db.insert('addresses', { customer_id: customer.id, ...body, label: body.label || 'Endereço', complement: body.complement ?? null, reference: body.reference ?? null, created_at: nowIso() })
    return { id }
  })

  app.delete('/v1/me/addresses/:id', async (req) => {
    const customer = requireCustomer(req)
    const { id } = req.params as { id: string }
    db.run('UPDATE addresses SET active = 0 WHERE id = ? AND customer_id = ?', Number(id), customer.id)
    return { ok: true }
  })

  // Portabilidade/consulta (LGPD §11.1).
  app.get('/v1/me/export', async (req) => {
    const customer = requireCustomer(req)
    return {
      customer: { name: customer.name, phone: customer.phone, email: customer.email, created_at: customer.created_at },
      addresses: db.all('SELECT label, street, number, complement, district, city, state, zip, reference, created_at FROM addresses WHERE customer_id = ?', customer.id),
      consents: db.all('SELECT type, granted, text_version, source, created_at FROM consents WHERE customer_id = ? ORDER BY id', customer.id),
      orders: db.all('SELECT public_number, status, total_cents, created_at FROM orders WHERE customer_id = ? ORDER BY created_at', customer.id),
    }
  })

  // Exclusão = anonimização, preservando registros financeiros obrigatórios (LGPD §11.1).
  app.delete('/v1/me', async (req, reply) => {
    const customer = requireCustomer(req)
    anonymizeCustomer(customer.id, { type: 'CUSTOMER', id: customer.id, name: customer.name, storeId: customer.store_id, ip: req.ip })
    const token = req.cookies[CUSTOMER_COOKIE]
    if (token) revokeSession(token)
    reply.clearCookie(CUSTOMER_COOKIE, { path: '/' })
    return { ok: true }
  })
}

export function anonymizeCustomer(customerId: number, actor: Parameters<typeof audit>[0]) {
  const now = nowIso()
  const anonPhone = `anon-${customerId}`
  db.update('customers', customerId, {
    name: 'Cliente anonimizado',
    phone: anonPhone,
    email: null,
    birth_date: null,
    notes: null,
    marketing_consent: 0,
    anonymized_at: now,
    updated_at: now,
  })
  db.run('UPDATE addresses SET active = 0, street = ?, number = ?, complement = NULL, reference = NULL, lat = NULL, lng = NULL WHERE customer_id = ?', '[removido]', '-', customerId)
  db.run(
    `UPDATE orders SET customer_name = 'Cliente anonimizado', customer_phone = ?, address = NULL
     WHERE customer_id = ? AND status IN ('COMPLETED','CANCELLED','REFUSED','FAILED')`,
    anonPhone,
    customerId,
  )
  db.run('UPDATE sessions SET revoked_at = ? WHERE customer_id = ? AND revoked_at IS NULL', now, customerId)
  audit(actor, 'customer.anonymize', 'customer', customerId)
}
