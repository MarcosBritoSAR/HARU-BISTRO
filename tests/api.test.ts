// Testes de integração da API (DOCUMENT.md §13). Rodar: npm test
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import type { FastifyInstance } from 'fastify'

process.env.SEED_DEMO_ORDERS = 'false'
process.env.DEV_EXPOSE_OTP = 'true'
process.env.DISABLE_RATE_LIMIT = 'true'

const { db, openDatabase, closeDatabase } = await import('../server/db.ts')
const { seedIfEmpty } = await import('../server/seed.ts')
const { buildApp } = await import('../server/index.ts')
const { buildMockWebhook } = await import('../server/services/payments.ts')

let app: FastifyInstance

before(async () => {
  openDatabase(':memory:')
  seedIfEmpty()
  // Loja aberta 24h durante os testes.
  db.run('DELETE FROM business_hours')
  for (let d = 0; d < 7; d++) db.insert('business_hours', { store_id: 1, weekday: d, opens: '00:00', closes: '00:00' })
  app = await buildApp({ logger: false })
})

after(async () => {
  await app.close()
  closeDatabase()
})

const address = { street: 'Rua Augusta', number: '100', district: 'Consolação', city: 'São Paulo', state: 'SP', zip: '01305-000' }
const productId = (name: string) => db.get<{ id: number }>('SELECT id FROM products WHERE name = ?', name)!.id
const optionId = (name: string) => db.get<{ id: number }>('SELECT id FROM options WHERE name = ?', name)!.id
const stockOf = (name: string) => db.get<{ stock_qty: number }>('SELECT stock_qty FROM inventory_items WHERE name = ?', name)!.stock_qty

let keySeq = 0
function orderBody(overrides: Record<string, unknown> = {}) {
  return {
    idempotencyKey: `test-key-${Date.now()}-${keySeq++}`,
    items: [{ productId: productId('Salmon Lovers'), quantity: 1 }],
    fulfillment: 'DELIVERY',
    address,
    paymentMethod: 'CASH',
    customer: { name: 'Cliente Teste', phone: '(11) 98765-4321' },
    acceptTerms: true,
    ...overrides,
  }
}

async function login(email: string, password = 'haru1234') {
  const res = await app.inject({ method: 'POST', url: '/v1/admin/auth/login', payload: { email, password } })
  assert.equal(res.statusCode, 200, res.body)
  const cookie = res.cookies.find((c) => c.name === 'haru_staff')!
  return { cookie: `haru_staff=${cookie.value}` }
}

async function post(url: string, payload: unknown, headers: Record<string, string> = {}) {
  return app.inject({ method: 'POST', url, payload: payload as object, headers })
}

describe('Checkout e pedido', () => {
  test('cotação recalcula preço, taxa e promessa no servidor', async () => {
    const res = await post('/v1/checkout/quote', { items: [{ productId: productId('Salmon Lovers'), quantity: 2 }], fulfillment: 'DELIVERY', address })
    const q = res.json()
    assert.equal(q.ok, true, JSON.stringify(q.issues))
    assert.equal(q.totals.subtotal, 13600)
    assert.equal(q.totals.deliveryFee, 500)
    assert.equal(q.zone.name, 'Região central')
    assert.ok(q.estimate.min > 0)
  })

  test('valida grupos obrigatórios de adicionais', async () => {
    const res = await post('/v1/checkout/quote', { items: [{ productId: productId('Temaki Salmão'), quantity: 1 }], fulfillment: 'PICKUP' })
    const q = res.json()
    assert.equal(q.ok, false)
    assert.equal(q.issues[0].code, 'OPTION_MIN')
    const ok = await post('/v1/checkout/quote', { items: [{ productId: productId('Temaki Salmão'), quantity: 1, optionIds: [optionId('Tradicional'), optionId('Cream cheese extra')] }], fulfillment: 'PICKUP' })
    assert.equal(ok.json().totals.subtotal, 2700)
  })

  test('endereço fora da área bloqueia confirmação', async () => {
    const res = await post('/v1/orders', orderBody({ address: { ...address, district: 'Moema', zip: '04077-000' } }))
    assert.equal(res.statusCode, 422)
    assert.equal(res.json().error.code, 'DELIVERY_AREA_UNAVAILABLE')
  })

  test('duplo clique não cria dois pedidos (idempotência) e baixa estoque uma vez', async () => {
    const before = stockOf('Salmão fresco')
    const body = orderBody()
    const [a, b] = await Promise.all([post('/v1/orders', body), post('/v1/orders', body)])
    assert.ok([200, 201].includes(a.statusCode), a.body)
    assert.equal(a.json().id, b.json().id)
    assert.equal(a.json().status, 'PENDING_ACCEPTANCE')
    assert.equal(stockOf('Salmão fresco'), before - 200)
    assert.equal(db.get<{ n: number }>('SELECT COUNT(*) n FROM orders WHERE idempotency_key = ?', body.idempotencyKey)!.n, 1)
  })

  test('dois clientes disputam o último item: só um pedido passa', async () => {
    db.run(`UPDATE inventory_items SET stock_qty = 60 WHERE name = 'Refrigerante lata'`)
    db.run(`UPDATE inventory_items SET stock_qty = 1 WHERE name = 'Refrigerante lata'`)
    const items = [{ productId: productId('Refrigerante lata'), quantity: 1, optionIds: [optionId('Guaraná')] }, { productId: productId('Salmon Lovers'), quantity: 1 }]
    const r1 = await post('/v1/orders', orderBody({ items }))
    const r2 = await post('/v1/orders', orderBody({ items, customer: { name: 'Outro', phone: '11912345678' } }))
    assert.equal(r1.statusCode, 201, r1.body)
    assert.equal(r2.statusCode, 422)
    assert.equal(stockOf('Refrigerante lata'), 0)
    db.run(`UPDATE inventory_items SET stock_qty = 60 WHERE name = 'Refrigerante lata'`)
  })

  test('loja pausada não aceita pedidos', async () => {
    db.run('UPDATE stores SET paused = 1')
    const res = await post('/v1/orders', orderBody())
    assert.equal(res.json().error.code, 'STORE_PAUSED')
    db.run('UPDATE stores SET paused = 0')
  })

  test('cupom de primeiro pedido e limite por cliente', async () => {
    const phone = '11955554444'
    const items = [{ productId: productId('Combo Especial'), quantity: 1, optionIds: [optionId('Com hashi')] }]
    const first = await post('/v1/orders', orderBody({ items, couponCode: 'bemvindo10', customer: { name: 'Nova', phone } }))
    assert.equal(first.statusCode, 201, first.body)
    assert.equal(first.json().totals.discount, 799)
    const second = await post('/v1/orders', orderBody({ items, couponCode: 'BEMVINDO10', customer: { name: 'Nova', phone } }))
    assert.equal(second.json().error.code, 'COUPON_INVALID')
  })
})

describe('Pagamento online', () => {
  test('Pix: webhook duplicado 5x gera um único efeito; assinatura é verificada', async () => {
    const res = await post('/v1/orders', orderBody({ paymentMethod: 'PIX' }))
    assert.equal(res.statusCode, 201, res.body)
    const order = res.json()
    assert.equal(order.status, 'PENDING_PAYMENT')
    const track = (await app.inject({ method: 'GET', url: `/v1/orders/track/${order.trackingToken}` })).json()
    assert.ok(track.payment.pixCode.startsWith('000201'))
    assert.ok(track.payment.pixQr.startsWith('data:image/png'))

    const ref = db.get<{ provider_reference: string }>('SELECT provider_reference FROM payments WHERE order_id = ?', order.id)!.provider_reference
    const bad = await post('/v1/webhooks/payments/mock', { id: 'x', type: 'charge.updated', data: { reference: ref, status: 'approved' } }, { 'x-signature': 'invalida' })
    assert.equal(bad.statusCode, 401)

    const hook = buildMockWebhook(ref, 'approved')
    for (let i = 0; i < 5; i++) {
      const r = await app.inject({ method: 'POST', url: '/v1/webhooks/payments/mock', headers: { 'content-type': 'application/json', 'x-signature': hook.signature }, payload: hook.body })
      assert.equal(r.statusCode, 200)
    }
    const row = db.get<{ status: string; payment_status: string }>('SELECT status, payment_status FROM orders WHERE id = ?', order.id)!
    assert.equal(row.status, 'PENDING_ACCEPTANCE')
    assert.equal(row.payment_status, 'PAID')
    const approvals = db.get<{ n: number }>(`SELECT COUNT(*) n FROM order_events WHERE order_id = ? AND type = 'PAYMENT_APPROVED'`, order.id)!.n
    assert.equal(approvals, 1)
  })

  test('cartão recusado falha o pedido e devolve o estoque', async () => {
    const before = stockOf('Salmão fresco')
    const order = (await post('/v1/orders', orderBody({ paymentMethod: 'CARD_ONLINE' }))).json()
    assert.equal(stockOf('Salmão fresco'), before - 200)
    await post(`/v1/orders/track/${order.trackingToken}/simulate-payment`, { result: 'declined' })
    const row = db.get<{ status: string }>('SELECT status FROM orders WHERE id = ?', order.id)!
    assert.equal(row.status, 'FAILED')
    assert.equal(stockOf('Salmão fresco'), before)
  })
})

describe('Operação e permissões', () => {
  test('fluxo completo de entrega com gerente', async () => {
    const { cookie } = await login('gerente@haru.local')
    const order = (await post('/v1/orders', orderBody())).json()
    const h = { cookie }
    let r = await post(`/v1/admin/orders/${order.id}/accept`, {}, h)
    assert.equal(r.json().status, 'CONFIRMED')
    r = await post(`/v1/admin/orders/${order.id}/status`, { to: 'OUT_FOR_DELIVERY' }, h)
    assert.equal(r.statusCode, 422) // pular etapas não é permitido
    for (const to of ['IN_PREPARATION', 'READY', 'OUT_FOR_DELIVERY', 'COMPLETED']) {
      r = await post(`/v1/admin/orders/${order.id}/status`, { to }, h)
      assert.equal(r.statusCode, 200, r.body)
    }
    const final = r.json()
    assert.equal(final.status, 'COMPLETED')
    assert.equal(final.paymentStatus, 'PAID')
    assert.ok(final.timeline.length >= 6)
  })

  test('cozinha não cancela; atendente não cancela pedido pago online', async () => {
    const kitchen = await login('cozinha@haru.local')
    const order = (await post('/v1/orders', orderBody())).json()
    const r = await post(`/v1/admin/orders/${order.id}/cancel`, { reason: 'teste' }, kitchen)
    assert.equal(r.statusCode, 403)

    const paid = (await post('/v1/orders', orderBody({ paymentMethod: 'PIX' }))).json()
    await post(`/v1/orders/track/${paid.trackingToken}/simulate-payment`, { result: 'approved' })
    const attendant = await login('atendente@haru.local')
    const r2 = await post(`/v1/admin/orders/${paid.id}/cancel`, { reason: 'teste' }, attendant)
    assert.equal(r2.statusCode, 403)
  })

  test('cancelamento com motivo estorna estoque, libera cupom e reembolsa pagamento online', async () => {
    const manager = await login('gerente@haru.local')
    const before = stockOf('Salmão fresco')
    const created = await post('/v1/orders', orderBody({ paymentMethod: 'PIX', couponCode: 'FRETEGRATIS', items: [{ productId: productId('Combo Família'), quantity: 1 }], customer: { name: 'Carla', phone: '11933332222' } }))
    assert.equal(created.statusCode, 201, created.body)
    const order = created.json()
    await post(`/v1/orders/track/${order.trackingToken}/simulate-payment`, { result: 'approved' })
    await post(`/v1/admin/orders/${order.id}/accept`, {}, manager)
    const noReason = await post(`/v1/admin/orders/${order.id}/cancel`, { reason: '' }, manager)
    assert.equal(noReason.statusCode, 400)
    const r = await post(`/v1/admin/orders/${order.id}/cancel`, { reason: 'Cliente pediu' }, manager)
    assert.equal(r.json().status, 'CANCELLED', r.body)
    assert.equal(stockOf('Salmão fresco'), before)
    await new Promise((res) => setTimeout(res, 50))
    const row = db.get<{ payment_status: string }>('SELECT payment_status FROM orders WHERE id = ?', order.id)!
    assert.equal(row.payment_status, 'REFUNDED')
    const redemption = db.get<{ status: string }>('SELECT status FROM coupon_redemptions WHERE order_id = ?', order.id)!
    assert.equal(redemption.status, 'RELEASED')
  })

  test('cliente cancela pelo link antes da aceitação; depois do preparo, não', async () => {
    const order = (await post('/v1/orders', orderBody())).json()
    const ok = await post(`/v1/orders/track/${order.trackingToken}/cancel`, { reason: 'mudei de ideia' })
    assert.equal(ok.json().status, 'CANCELLED')

    const manager = await login('gerente@haru.local')
    const o2 = (await post('/v1/orders', orderBody())).json()
    await post(`/v1/admin/orders/${o2.id}/accept`, {}, manager)
    await post(`/v1/admin/orders/${o2.id}/status`, { to: 'IN_PREPARATION' }, manager)
    const denied = await post(`/v1/orders/track/${o2.trackingToken}/cancel`, {})
    assert.equal(denied.json().error.code, 'CANCEL_NOT_ALLOWED')
  })

  test('rotas internas exigem autenticação e usuário desativado perde acesso', async () => {
    const anon = await app.inject({ method: 'GET', url: '/v1/admin/orders' })
    assert.equal(anon.statusCode, 401)
    const admin = await login('admin@haru.local', 'admin123')
    const courier = await login('entregador@haru.local')
    const reports = await app.inject({ method: 'GET', url: '/v1/admin/reports/sales?from=2026-01-01&to=2026-12-31', headers: courier })
    assert.equal(reports.statusCode, 403)
    const courierId = db.get<{ id: number }>(`SELECT id FROM users WHERE email = 'entregador@haru.local'`)!.id
    await app.inject({ method: 'PATCH', url: `/v1/admin/users/${courierId}`, headers: admin, payload: { active: false } })
    const after = await app.inject({ method: 'GET', url: '/v1/admin/me', headers: courier })
    assert.equal(after.statusCode, 401)
  })

  test('auditoria é imutável', () => {
    assert.throws(() => db.run('DELETE FROM audit_logs'))
    assert.throws(() => db.run(`UPDATE order_events SET reason = 'x'`))
  })

  test('relatório de vendas calcula indicadores', async () => {
    const manager = await login('gerente@haru.local')
    const today = new Date().toISOString().slice(0, 10)
    const r = await app.inject({ method: 'GET', url: `/v1/admin/reports/sales?from=2026-01-01&to=${today < '2026-12-31' ? '2026-12-31' : today}`, headers: manager })
    assert.equal(r.statusCode, 200, r.body)
    const report = r.json()
    assert.ok(report.summary.completedOrders >= 1)
    assert.ok(report.summary.gross > 0)
  })
})

describe('Cliente (OTP)', () => {
  test('login por código, tentativas limitadas e histórico de pedidos', async () => {
    const phone = '11977776666'
    const req = (await post('/v1/auth/otp/request', { phone })).json()
    assert.match(req.devCode, /^\d{6}$/)
    const wrong = await post('/v1/auth/otp/verify', { phone, code: req.devCode === '000000' ? '111111' : '000000' })
    assert.equal(wrong.statusCode, 400)
    const ok = await post('/v1/auth/otp/verify', { phone, code: req.devCode, name: 'Maria' })
    assert.equal(ok.statusCode, 200)
    const cookie = `haru_customer=${ok.cookies.find((c) => c.name === 'haru_customer')!.value}`
    const reuse = await post('/v1/auth/otp/verify', { phone, code: req.devCode })
    assert.equal(reuse.statusCode, 400) // código invalidado após uso
    await post('/v1/orders', orderBody({ customer: { name: 'Maria', phone } }), { cookie })
    const mine = await app.inject({ method: 'GET', url: '/v1/me/orders', headers: { cookie } })
    assert.equal(mine.json().length, 1)
  })
})

describe('Imagens da loja no banco', () => {
  // PNG 1x1 válido.
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

  test('envia, serve, substitui e remove o logo; rejeita arquivo disfarçado', async () => {
    const admin = await login('admin@haru.local', 'admin123')
    const up = await post('/v1/admin/settings/images/logo', { dataUrl: png }, admin)
    assert.equal(up.statusCode, 200, up.body)
    const url = up.json().url as string
    assert.match(url, /^\/media\/[a-z0-9]+$/)
    assert.equal((await app.inject({ method: 'GET', url: '/v1/storefront' })).json().logoUrl, url)

    const img = await app.inject({ method: 'GET', url })
    assert.equal(img.statusCode, 200)
    assert.equal(img.headers['content-type'], 'image/png')
    assert.equal(img.rawPayload.subarray(1, 4).toString(), 'PNG')

    const second = (await post('/v1/admin/settings/images/logo', { dataUrl: png }, admin)).json().url
    assert.notEqual(second, url)
    assert.equal((await app.inject({ method: 'GET', url })).statusCode, 404) // imagem antiga apagada
    assert.equal(db.get<{ n: number }>(`SELECT COUNT(*) n FROM media WHERE purpose = 'STORE_LOGO'`)!.n, 1)

    const fake = 'data:image/png;base64,' + Buffer.from('<script>alert(1)</script>').toString('base64')
    assert.equal((await post('/v1/admin/settings/images/hero', { dataUrl: fake }, admin)).statusCode, 400)

    const kitchen = await login('cozinha@haru.local')
    assert.equal((await post('/v1/admin/settings/images/hero', { dataUrl: png }, kitchen)).statusCode, 403)

    const del = await app.inject({ method: 'DELETE', url: '/v1/admin/settings/images/logo', headers: admin })
    assert.equal(del.statusCode, 200)
    assert.equal((await app.inject({ method: 'GET', url: '/v1/storefront' })).json().logoUrl, null)
    assert.equal(db.get<{ n: number }>('SELECT COUNT(*) n FROM media')!.n, 0)
  })
})
