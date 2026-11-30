import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { config } from '../config.ts'
import { db } from '../db.ts'
import { hmac, safeEqual } from '../lib/crypto.ts'
import { AppError, notFound, unauthorized } from '../lib/errors.ts'
import { nowIso } from '../lib/time.ts'
import { parse } from '../http.ts'
import { applyPaymentUpdate, getOrderForStore, serializeOrder } from '../services/orders.ts'
import { enqueueEvent } from '../services/outbox.ts'
import { normalizePhone } from '../services/pricing.ts'
import { getDefaultStoreId, getStore } from '../services/store.ts'

declare module 'fastify' {
  interface FastifyRequest {
    rawBody?: string
  }
}

function verifySignature(req: FastifyRequest, secret: string, header: string, prefix = '') {
  const provided = String(req.headers[header] ?? '')
  const expected = prefix + hmac(secret, req.rawBody ?? '')
  if (!provided || !safeEqual(provided, expected)) throw new AppError(401, 'INVALID_SIGNATURE', 'Assinatura inválida.')
}

function requireN8n(req: FastifyRequest) {
  const provided = String(req.headers['x-n8n-secret'] ?? '')
  if (!provided || !safeEqual(provided, config.n8nSecret)) throw unauthorized('Token de serviço inválido.')
}

const mockPaymentSchema = z.object({
  id: z.string().min(1).max(100),
  type: z.string().max(60),
  data: z.object({ reference: z.string().min(1).max(100), status: z.enum(['approved', 'declined', 'expired']) }),
})

export async function webhookRoutes(app: FastifyInstance) {
  // Webhook do gateway: verifica assinatura, persiste e processa com idempotência (§10.4).
  app.post('/v1/webhooks/payments/:provider', async (req) => {
    const { provider } = req.params as { provider: string }
    if (provider !== 'mock') throw notFound('Provedor não configurado.')
    verifySignature(req, config.paymentWebhookSecret, 'x-signature')
    const body = parse(mockPaymentSchema, req.body)
    const result = applyPaymentUpdate(provider, body.id, body.data.reference, body.data.status, body.type)
    return { received: true, ...result }
  })

  // WhatsApp Cloud API — verificação do webhook (GET).
  app.get('/v1/webhooks/whatsapp', async (req, reply) => {
    const q = req.query as Record<string, string>
    const verifyToken = process.env.WHATSAPP_VERIFY_TOKEN
    if (verifyToken && q['hub.mode'] === 'subscribe' && q['hub.verify_token'] === verifyToken) {
      return reply.type('text/plain').send(q['hub.challenge'])
    }
    return reply.status(403).send('forbidden')
  })

  // WhatsApp Cloud API — mensagens e status (POST). Responde rápido e delega ao n8n via outbox.
  app.post('/v1/webhooks/whatsapp', async (req) => {
    const appSecret = process.env.WHATSAPP_APP_SECRET
    if (!appSecret) throw notFound('Integração WhatsApp não configurada.')
    verifySignature(req, appSecret, 'x-hub-signature-256', 'sha256=')
    const storeId = getDefaultStoreId()
    const store = getStore(storeId)
    const body = req.body as {
      entry?: { changes?: { value?: { messages?: { id: string; from: string; text?: { body?: string } }[]; statuses?: { id: string; status: string; recipient_id: string }[] } }[] }[]
    }
    for (const entry of body.entry ?? []) {
      for (const change of entry.changes ?? []) {
        for (const msg of change.value?.messages ?? []) {
          const dup = db.get('SELECT 1 FROM webhook_events WHERE provider = ? AND event_id = ?', 'whatsapp', msg.id)
          if (dup) continue
          db.insert('webhook_events', { provider: 'whatsapp', event_id: msg.id, type: 'message', payload: null, received_at: nowIso(), processed_at: nowIso() })
          const phone = normalizePhone(msg.from)
          const text = msg.text?.body?.trim() ?? ''
          // Opt-out de marketing por palavra-chave (§7.4).
          if (phone && /^(sair|parar|stop|cancelar promo[cç][oõ]es)$/i.test(text)) {
            const customer = db.get<{ id: number; marketing_consent: number }>('SELECT id, marketing_consent FROM customers WHERE store_id = ? AND phone = ?', storeId, phone)
            if (customer?.marketing_consent) {
              db.update('customers', customer.id, { marketing_consent: 0, updated_at: nowIso() })
              db.insert('consents', { customer_id: customer.id, type: 'MARKETING', granted: 0, text_version: store.privacy_text_version, source: 'WHATSAPP_OPTOUT', created_at: nowIso() })
            }
          }
          enqueueEvent(storeId, 'whatsapp.message_received', { type: 'customer_phone', id: phone ?? msg.from }, {
            provider_message_id: msg.id,
            customer_phone: phone ?? msg.from,
            text: text.slice(0, 1000),
          })
        }
        for (const st of change.value?.statuses ?? []) {
          const key = `${st.id}:${st.status}`
          const dup = db.get('SELECT 1 FROM webhook_events WHERE provider = ? AND event_id = ?', 'whatsapp', key)
          if (dup) continue
          db.insert('webhook_events', { provider: 'whatsapp', event_id: key, type: 'status', payload: JSON.stringify({ status: st.status }), received_at: nowIso(), processed_at: nowIso() })
        }
      }
    }
    return { received: true }
  })

  // ---------- n8n: API autorizada por token de serviço ----------
  // Contexto mínimo de um pedido para montar mensagens (inclui consentimento de marketing).
  app.get('/v1/integrations/n8n/orders/:id', async (req) => {
    requireN8n(req)
    const { id } = req.params as { id: string }
    const storeId = getDefaultStoreId()
    const order = getOrderForStore(storeId, id)
    const data = serializeOrder(order, { internal: false })
    const consent = db.get<{ marketing_consent: number }>('SELECT marketing_consent FROM customers WHERE id = ?', order.customer_id)
    return {
      public_number: data.publicNumber,
      status: data.status,
      status_label: data.statusLabel,
      customer_name: data.customer.name.split(' ')[0],
      customer_phone: data.customer.phone,
      marketing_consent: !!consent?.marketing_consent,
      fulfillment: data.fulfillment,
      total_cents: data.totals.total,
      estimate: data.estimate,
      tracking_url: `${config.publicUrl}/pedido/${data.trackingToken}`,
      store: getStore(storeId).name,
    }
  })

  // n8n reporta resultado do envio de mensagem (correlacionado ao pedido).
  app.post('/v1/integrations/n8n/events', async (req) => {
    requireN8n(req)
    const body = parse(
      z.object({
        type: z.enum(['notification.sent', 'notification.failed', 'handoff.requested']),
        event_id: z.string().max(100).optional(),
        order_id: z.string().max(60).optional(),
        provider_message_id: z.string().max(200).optional(),
        detail: z.string().max(500).optional(),
      }),
      req.body,
    )
    const storeId = getDefaultStoreId()
    if (body.order_id) {
      const order = getOrderForStore(storeId, body.order_id)
      db.insert('order_events', {
        order_id: order.id,
        type: body.type.toUpperCase().replace('.', '_'),
        actor_type: 'SYSTEM',
        actor_name: 'n8n',
        reason: body.detail ?? null,
        data: JSON.stringify({ event_id: body.event_id, provider_message_id: body.provider_message_id }),
        created_at: nowIso(),
      })
    }
    if (body.type === 'handoff.requested')
      enqueueEvent(storeId, 'support.handoff_requested', { type: 'order', id: body.order_id ?? 'none' }, { detail: body.detail ?? null })
    return { ok: true }
  })
}
