import QRCode from 'qrcode'
import type { PaymentMethod } from '../../shared/domain.ts'
import { config } from '../config.ts'
import { db } from '../db.ts'
import { hmac, prefixedId } from '../lib/crypto.ts'
import { addMinutes, nowIso } from '../lib/time.ts'

// Interface de gateway (DOCUMENT.md §8.1 — fornecedor [VALIDAR]).
// O provedor "mock" simula Pix e cartão online, inclusive o webhook assinado,
// permitindo homologar o fluxo completo. Para produção, implemente PaymentGateway
// com o provedor escolhido (Mercado Pago, Pagar.me, Asaas, etc.) e registre em `gateways`.

export type ChargeResult = {
  providerReference: string
  pixCode?: string
  checkoutUrl?: string
  expiresAt?: string
}

export interface PaymentGateway {
  name: string
  createCharge(input: { paymentId: string; orderId: string; amountCents: number; method: PaymentMethod; description: string }): Promise<ChargeResult> | ChargeResult
  refund(input: { providerReference: string; amountCents: number }): Promise<{ ok: boolean }> | { ok: boolean }
}

function crc16(payload: string) {
  let crc = 0xffff
  for (let i = 0; i < payload.length; i++) {
    crc ^= payload.charCodeAt(i) << 8
    for (let j = 0; j < 8; j++) crc = crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1
  }
  return (crc & 0xffff).toString(16).toUpperCase().padStart(4, '0')
}

const field = (id: string, value: string) => `${id}${String(value.length).padStart(2, '0')}${value}`

const mockGateway: PaymentGateway = {
  name: 'mock',
  createCharge({ amountCents, method, paymentId }) {
    const providerReference = prefixedId('mock')
    if (method === 'PIX') {
      const merchant = field('00', 'br.gov.bcb.pix') + field('25', `pix.simulado.local/qr/${providerReference}`)
      const body =
        field('00', '01') +
        field('26', merchant) +
        field('52', '0000') +
        field('53', '986') +
        field('54', (amountCents / 100).toFixed(2)) +
        field('58', 'BR') +
        field('59', 'HARU BISTRO SIMULADO') +
        field('60', 'SAO PAULO') +
        field('62', field('05', paymentId.slice(-25))) +
        '6304'
      return {
        providerReference,
        pixCode: body + crc16(body),
        expiresAt: addMinutes(new Date(), config.pixExpirationMinutes).toISOString(),
      }
    }
    return { providerReference, expiresAt: addMinutes(new Date(), 30).toISOString() }
  },
  refund() {
    return { ok: true }
  },
}

const gateways: Record<string, PaymentGateway> = { mock: mockGateway }
export const activeGateway = () => gateways[process.env.PAYMENT_PROVIDER ?? 'mock'] ?? mockGateway

export type PaymentRow = {
  id: string
  order_id: string
  provider: string
  provider_reference: string
  method: PaymentMethod
  amount_cents: number
  status: string
  pix_code: string | null
  checkout_url: string | null
  expires_at: string | null
  paid_at: string | null
  refunded_at: string | null
  created_at: string
}

export async function createCharge(orderId: string, amountCents: number, method: PaymentMethod, description: string) {
  const gateway = activeGateway()
  const paymentId = prefixedId('pay')
  const charge = await gateway.createCharge({ paymentId, orderId, amountCents, method, description })
  db.insert('payments', {
    id: paymentId,
    order_id: orderId,
    provider: gateway.name,
    provider_reference: charge.providerReference,
    method,
    amount_cents: amountCents,
    status: 'PENDING',
    pix_code: charge.pixCode ?? null,
    checkout_url: charge.checkoutUrl ?? null,
    expires_at: charge.expiresAt ?? null,
    created_at: nowIso(),
    updated_at: nowIso(),
  })
  return paymentId
}

export async function pixQrDataUrl(pixCode: string) {
  return QRCode.toDataURL(pixCode, { margin: 1, width: 280 })
}

export async function refundPayment(payment: PaymentRow) {
  const gateway = gateways[payment.provider] ?? activeGateway()
  const result = await gateway.refund({ providerReference: payment.provider_reference, amountCents: payment.amount_cents })
  return result.ok
}

/** Monta um webhook assinado do provedor simulado (usado pelo botão "simular pagamento" em homologação). */
export function buildMockWebhook(providerReference: string, status: 'approved' | 'declined' | 'expired') {
  const body = JSON.stringify({ id: prefixedId('whk'), type: 'charge.updated', data: { reference: providerReference, status } })
  return { body, signature: hmac(config.paymentWebhookSecret, body) }
}
