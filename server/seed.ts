import { randomUUID } from 'node:crypto'
import { config } from './config.ts'
import { db, tx } from './db.ts'
import { hashPassword, randomToken } from './lib/crypto.ts'
import { nowIso } from './lib/time.ts'

const img = (id: string) => `https://images.unsplash.com/${id}?auto=format&fit=crop&w=900&q=80`

/** Popula o banco na primeira execução. Idempotente: não faz nada se já existir loja. */
export function seedIfEmpty() {
  if (db.get('SELECT 1 FROM stores LIMIT 1')) return false
  tx(() => {
    const now = nowIso()
    const storeId = db.insert('stores', {
      name: 'Haru Bistrô',
      slug: 'haru-bistro',
      tagline: 'Sabores frescos, preparados na hora e entregues com todo cuidado.',
      timezone: 'America/Sao_Paulo',
      phone: '(11) 3333-4444',
      whatsapp: '+5511999990000',
      email: 'contato@haru.local',
      address: 'Rua das Flores, 120 — Bela Vista, São Paulo/SP',
      hero_image_url: img('photo-1579871494447-9811cf80d66c'),
      base_prep_minutes: 25,
      base_delivery_minutes: 20,
      min_order_cents: 3000,
      capacity_per_slot: 25,
      slot_minutes: 30,
      customer_cancel_minutes: 5,
      cancellation_policy:
        'Você pode cancelar sem custo enquanto o pedido aguarda confirmação ou até 5 minutos após a confirmação. Depois que o preparo começar, fale com a loja: avaliaremos cada caso.',
      created_at: now,
      updated_at: now,
    })

    // Horário: todos os dias 11:00–15:00 e 17:30–00:00 (exemplo; ajuste em Configurações).
    for (let d = 0; d < 7; d++) {
      db.insert('business_hours', { store_id: storeId, weekday: d, opens: '11:00', closes: '15:00' })
      db.insert('business_hours', { store_id: storeId, weekday: d, opens: '17:30', closes: '00:00' })
    }

    const users: [string, string, string, string][] = [
      ['Administrador', config.seedAdminEmail, 'ADMIN', config.seedAdminPassword],
      ['Gerente Demo', 'gerente@haru.local', 'MANAGER', 'haru1234'],
      ['Atendente Demo', 'atendente@haru.local', 'ATTENDANT', 'haru1234'],
      ['Cozinha Demo', 'cozinha@haru.local', 'KITCHEN', 'haru1234'],
      ['Expedição Demo', 'expedicao@haru.local', 'EXPEDITION', 'haru1234'],
      ['Entregador Demo', 'entregador@haru.local', 'COURIER', 'haru1234'],
    ]
    for (const [name, email, role, password] of users) {
      db.insert('users', { store_id: storeId, name, email, role, password_hash: hashPassword(password), active: 1, created_at: now, updated_at: now })
    }

    // Insumos (custo por unidade base em centavos).
    const inv = (name: string, unit: string, stock: number, min: number, cost: number, perishable = false) =>
      db.insert('inventory_items', { store_id: storeId, name, unit, stock_qty: stock, min_qty: min, unit_cost_cents: cost, perishable, active: 1, supplier: perishable ? 'Peixaria Central' : 'Atacado Oriental', created_at: now, updated_at: now })
    const I = {
      salmao: inv('Salmão fresco', 'g', 6000, 1500, 12, true), // R$ 120/kg
      atum: inv('Atum fresco', 'g', 2500, 800, 15, true),
      arroz: inv('Arroz para sushi (cozido)', 'g', 15000, 3000, 1),
      cream: inv('Cream cheese', 'g', 4000, 800, 4),
      nori: inv('Alga nori', 'folha', 300, 60, 45),
      cebolinha: inv('Cebolinha', 'g', 800, 150, 3, true),
      kani: inv('Kani', 'g', 2000, 400, 5),
      pepino: inv('Pepino japonês', 'g', 1500, 300, 1, true),
      tempura: inv('Massa tempurá', 'g', 3000, 500, 1),
      shoyu: inv('Shoyu sachê', 'un', 400, 80, 25),
      coca: inv('Refrigerante lata', 'un', 60, 12, 280),
      agua: inv('Água mineral', 'un', 48, 12, 150),
      cha: inv('Chá verde gelado', 'un', 30, 6, 400),
      banana: inv('Banana', 'un', 30, 6, 50, true),
      sorvete: inv('Sorvete de creme', 'g', 3000, 500, 4),
    }

    const cat = (name: string, position: number) =>
      db.insert('categories', { store_id: storeId, name, slug: name.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-'), position, visible: 1, created_at: now, updated_at: now })
    const C = {
      combos: cat('Combos', 1),
      temakis: cat('Temakis', 2),
      hot: cat('Hot rolls', 3),
      uramaki: cat('Uramakis', 4),
      sashimi: cat('Sashimis', 5),
      bebidas: cat('Bebidas', 6),
      sobremesas: cat('Sobremesas', 7),
    }

    let pos = 0
    const product = (
      categoryId: number,
      p: { name: string; description: string; price: number; image: string; tags?: string[]; allergens: string[]; featured?: boolean; pieces?: number; serves?: number; promo?: number },
      recipe: [number, number][],
      groups: { name: string; min: number; max: number; options: [string, number][] }[] = [],
    ) => {
      const id = db.insert('products', {
        store_id: storeId,
        category_id: categoryId,
        name: p.name,
        slug: p.name.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-'),
        description: p.description,
        image_url: p.image,
        price_cents: p.price,
        promo_price_cents: p.promo ?? null,
        tags: p.tags ?? [],
        allergens: p.allergens,
        featured: p.featured ? 1 : 0,
        position: pos++,
        pieces: p.pieces ?? null,
        serves: p.serves ?? null,
        status: 'ACTIVE',
        created_at: now,
        updated_at: now,
      })
      for (const [itemId, qty] of recipe) db.insert('recipe_items', { product_id: id, inventory_item_id: itemId, quantity: qty, version: 1 })
      groups.forEach((g, gi) => {
        const gid = db.insert('option_groups', { product_id: id, name: g.name, min_select: g.min, max_select: g.max, position: gi })
        g.options.forEach(([name, price], oi) => db.insert('options', { group_id: gid, name, price_cents: price, active: 1, position: oi }))
      })
      return id
    }

    const molhos = { name: 'Molhos extras', min: 0, max: 3, options: [['Shoyu light', 0], ['Tarê', 200], ['Molho agridoce', 200], ['Gengibre extra', 150]] as [string, number][] }
    const fish = ['Peixe', 'Soja', 'Gergelim']

    product(C.combos, { name: 'Combo Especial', description: '30 peças variadas: 10 uramaki, 10 hossomaki e 10 nigiri.', price: 7990, image: img('photo-1579871494447-9811cf80d66c'), tags: ['Mais pedido'], allergens: [...fish, 'Leite'], featured: true, pieces: 30, serves: 2 }, [[I.salmao, 220], [I.arroz, 450], [I.nori, 3], [I.cream, 60], [I.shoyu, 2]], [molhos, { name: 'Hashi', min: 1, max: 1, options: [['Com hashi', 0], ['Sem hashi (sustentável)', 0]] }])
    product(C.combos, { name: 'Salmon Lovers', description: '16 peças premium de salmão fresco com cream cheese.', price: 6800, image: img('photo-1564489563601-c53cfc451e93'), tags: ['Novidade'], allergens: [...fish, 'Leite'], featured: true, pieces: 16, serves: 1 }, [[I.salmao, 200], [I.arroz, 200], [I.cream, 50], [I.nori, 1], [I.shoyu, 1]], [molhos])
    product(C.combos, { name: 'Combo Kawaii', description: '24 peças: uramaki, hossomaki e niguiri especial.', price: 5900, promo: 5290, image: img('photo-1559410545-0bdcd187e0a6'), tags: ['Promoção'], allergens: [...fish, 'Leite'], pieces: 24, serves: 1 }, [[I.salmao, 150], [I.kani, 60], [I.arroz, 330], [I.nori, 2], [I.shoyu, 1]], [molhos])
    product(C.combos, { name: 'Combo Família', description: '60 peças sortidas com salmão, atum, kani e hot rolls. Serve 4 pessoas.', price: 15990, image: img('photo-1611143669185-af224c5e3252'), allergens: [...fish, 'Leite', 'Glúten', 'Crustáceos'], pieces: 60, serves: 4 }, [[I.salmao, 400], [I.atum, 150], [I.kani, 100], [I.arroz, 900], [I.nori, 6], [I.cream, 120], [I.tempura, 80], [I.shoyu, 4]], [molhos])

    const temakiGroups = [
      { name: 'Ponto do arroz', min: 1, max: 1, options: [['Tradicional', 0], ['Pouco arroz', 0]] as [string, number][] },
      { name: 'Adicionais', min: 0, max: 3, options: [['Cream cheese extra', 300], ['Cebolinha extra', 100], ['Salmão extra (30g)', 900], ['Gergelim', 0]] as [string, number][] },
    ]
    product(C.temakis, { name: 'Temaki Salmão', description: 'Salmão fresco, cream cheese e cebolinha.', price: 2400, image: img('photo-1553621042-f6e147245754'), allergens: [...fish, 'Leite'], featured: true }, [[I.salmao, 80], [I.arroz, 80], [I.nori, 1], [I.cream, 20], [I.cebolinha, 5]], temakiGroups)
    product(C.temakis, { name: 'Temaki Atum', description: 'Atum fresco picado com cebolinha e gergelim.', price: 2600, image: img('photo-1617196034183-421b4917c92d'), allergens: fish }, [[I.atum, 80], [I.arroz, 80], [I.nori, 1], [I.cebolinha, 5]], temakiGroups)
    product(C.temakis, { name: 'Temaki Califórnia', description: 'Kani, pepino, manga e cream cheese.', price: 2100, image: img('photo-1582450871972-ab5ca641643d'), allergens: ['Crustáceos', 'Leite', 'Soja'] }, [[I.kani, 60], [I.pepino, 30], [I.arroz, 80], [I.nori, 1], [I.cream, 20]], temakiGroups)

    product(C.hot, { name: 'Hot Philadelphia', description: '8 unidades empanadas com salmão, cream cheese e cebolinha.', price: 4200, image: img('photo-1617196034796-73dfa7b1fd56'), allergens: [...fish, 'Leite', 'Glúten'] }, [[I.salmao, 80], [I.cream, 40], [I.arroz, 120], [I.nori, 1], [I.tempura, 40], [I.cebolinha, 3]], [{ name: 'Cobertura', min: 1, max: 1, options: [['Tarê', 0], ['Sem cobertura', 0], ['Tarê + cream cheese', 300]] }])
    product(C.hot, { name: 'Jow Sushi', description: '12 unidades crocantes com salmão e molho especial.', price: 4500, image: img('photo-1611143669185-af224c5e3252'), allergens: [...fish, 'Glúten'] }, [[I.salmao, 120], [I.arroz, 100], [I.tempura, 30]])

    product(C.uramaki, { name: 'Uramaki Filadélfia', description: '8 peças de salmão, cream cheese e gergelim.', price: 3200, image: img('photo-1617196035154-1e7e6e28b0db'), allergens: [...fish, 'Leite'] }, [[I.salmao, 70], [I.arroz, 120], [I.nori, 1], [I.cream, 30]])
    product(C.uramaki, { name: 'Uramaki Skin', description: '8 peças com pele de salmão grelhada e cebolinha.', price: 2900, image: img('photo-1563612116625-3012372fccce'), allergens: [...fish, 'Soja'] }, [[I.salmao, 40], [I.arroz, 120], [I.nori, 1], [I.cebolinha, 5]])

    product(C.sashimi, { name: 'Sashimi de Salmão', description: '10 fatias de salmão fresco.', price: 4900, image: img('photo-1534482421-64566f976cfa'), allergens: ['Peixe'] }, [[I.salmao, 180], [I.shoyu, 1]])
    product(C.sashimi, { name: 'Sashimi Misto', description: '12 fatias: salmão e atum.', price: 5600, image: img('photo-1583623025817-d180a2221d0a'), allergens: ['Peixe'] }, [[I.salmao, 110], [I.atum, 110], [I.shoyu, 1]])

    product(C.bebidas, { name: 'Refrigerante lata', description: '350 ml.', price: 700, image: img('photo-1622483767028-3f66f32aef97'), allergens: [] }, [[I.coca, 1]], [{ name: 'Sabor', min: 1, max: 1, options: [['Coca-Cola', 0], ['Coca-Cola Zero', 0], ['Guaraná', 0]] }])
    product(C.bebidas, { name: 'Água mineral', description: '500 ml, com ou sem gás.', price: 500, image: img('photo-1548839140-29a749e1cf4d'), allergens: [] }, [[I.agua, 1]], [{ name: 'Tipo', min: 1, max: 1, options: [['Sem gás', 0], ['Com gás', 0]] }])
    product(C.bebidas, { name: 'Chá verde gelado', description: 'Chá verde levemente adoçado, 450 ml.', price: 900, image: img('photo-1556679343-c7306c1976bc'), allergens: [] }, [[I.cha, 1]])

    product(C.sobremesas, { name: 'Banana caramelizada', description: 'Banana empanada com calda de caramelo e sorvete de creme.', price: 1800, image: img('photo-1488477181946-6428a0291777'), allergens: ['Glúten', 'Leite'] }, [[I.banana, 1], [I.tempura, 30], [I.sorvete, 80]])

    // Áreas de entrega por bairro e faixa de CEP.
    db.insert('delivery_zones', { store_id: storeId, name: 'Região central', kind: 'DISTRICT', districts: ['Bela Vista', 'Consolação', 'Liberdade', 'República', 'Sé'], fee_cents: 500, free_above_cents: 15000, min_order_cents: 0, extra_minutes: 0, active: 1, position: 1 })
    db.insert('delivery_zones', { store_id: storeId, name: 'Região intermediária', kind: 'DISTRICT', districts: ['Jardins', 'Jardim Paulista', 'Paraíso', 'Vila Mariana', 'Cerqueira César', 'Aclimação'], fee_cents: 800, free_above_cents: 20000, min_order_cents: 4000, extra_minutes: 10, active: 1, position: 2 })
    db.insert('delivery_zones', { store_id: storeId, name: 'Pinheiros e região', kind: 'DISTRICT', districts: ['Pinheiros', 'Vila Madalena', 'Perdizes'], fee_cents: 1200, min_order_cents: 6000, extra_minutes: 15, active: 1, position: 3 })
    db.insert('delivery_zones', { store_id: storeId, name: 'Faixa de CEP 013xx', kind: 'ZIP_RANGE', zip_start: '01300-000', zip_end: '01399-999', fee_cents: 600, min_order_cents: 0, extra_minutes: 5, active: 1, position: 4 })

    db.insert('coupons', { store_id: storeId, code: 'BEMVINDO10', description: '10% off no primeiro pedido', type: 'PERCENT', value: 10, max_discount_cents: 3000, min_order_cents: 4000, first_order_only: 1, max_uses_per_customer: 1, active: 1, created_at: now, updated_at: now })
    db.insert('coupons', { store_id: storeId, code: 'FRETEGRATIS', description: 'Frete grátis acima de R$ 80', type: 'FREE_DELIVERY', value: 0, min_order_cents: 8000, active: 1, created_at: now, updated_at: now })
    db.insert('coupons', { store_id: storeId, code: 'HARU15', description: 'R$ 15 de desconto em combos', type: 'FIXED', value: 1500, min_order_cents: 7000, category_ids: [C.combos], max_uses: 100, active: 1, created_at: now, updated_at: now })

    if (process.env.SEED_DEMO_ORDERS !== 'false') seedDemoOrders(storeId)
  })
  return true
}

/** Histórico de demonstração (14 dias) para relatórios. Pedidos inseridos diretamente, sem movimentar estoque. */
function seedDemoOrders(storeId: number) {
  const products = db.all<{ id: number; name: string; price_cents: number; category_id: number }>('SELECT id, name, price_cents, category_id FROM products WHERE store_id = ?', storeId)
  const costs = new Map(
    db
      .all<{ product_id: number; cost: number }>('SELECT r.product_id, SUM(r.quantity * i.unit_cost_cents) cost FROM recipe_items r JOIN inventory_items i ON i.id = r.inventory_item_id GROUP BY r.product_id')
      .map((r) => [r.product_id, Math.round(r.cost)]),
  )
  const names = ['Ana Souza', 'Lucas Martins', 'Juliana Lima', 'Pedro Alves', 'Camila Rocha', 'Rafael Costa', 'Beatriz Nunes', 'Thiago Ramos', 'Larissa Melo', 'Gustavo Pires']
  const districts = ['Bela Vista', 'Consolação', 'Liberdade', 'Paraíso', 'Vila Mariana', 'Jardins']
  const methods = ['PIX', 'PIX', 'CARD_ONLINE', 'CASH', 'CARD_ON_DELIVERY']
  const reasons = ['Cliente desistiu', 'Endereço fora da área', 'Item indisponível']
  let rand = 42
  const rnd = () => ((rand = (rand * 16807) % 2147483647) / 2147483647)
  const pick = <T>(list: T[]) => list[Math.floor(rnd() * list.length)]

  const customerIds = names.map((name, i) => {
    const phone = `+55119${String(80000000 + i * 1371).padStart(8, '0')}`
    const id = db.insert('customers', { store_id: storeId, name, phone, marketing_consent: i % 3 === 0 ? 1 : 0, created_at: nowIso(), updated_at: nowIso() })
    db.insert('consents', { customer_id: id, type: 'TRANSACTIONAL', granted: 1, text_version: 'v1', source: 'SEED', created_at: nowIso() })
    return { id, name, phone }
  })

  let seq = 0
  for (let day = 14; day >= 1; day--) {
    const count = 3 + Math.floor(rnd() * 6)
    for (let n = 0; n < count; n++) {
      const created = new Date(Date.now() - day * 86_400_000)
      created.setUTCHours(pick([15, 16, 21, 22, 23, 0, 1]), Math.floor(rnd() * 60), 0, 0)
      const customer = pick(customerIds)
      const fulfillment = rnd() < 0.75 ? 'DELIVERY' : 'PICKUP'
      const method = pick(methods)
      const cancelled = rnd() < 0.08
      const lines = Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => ({ p: pick(products), q: 1 + Math.floor(rnd() * 2) }))
      const subtotal = lines.reduce((s, l) => s + l.p.price_cents * l.q, 0)
      const fee = fulfillment === 'DELIVERY' ? pick([500, 800, 0]) : 0
      const discount = rnd() < 0.15 ? Math.round(subtotal * 0.1) : 0
      const cost = lines.reduce((s, l) => s + (costs.get(l.p.id) ?? 0) * l.q, 0)
      const id = randomUUID()
      seq++
      const at = (min: number) => new Date(created.getTime() + min * 60_000).toISOString()
      const status = cancelled ? 'CANCELLED' : 'COMPLETED'
      db.insert('orders', {
        id,
        store_id: storeId,
        public_number: `H-${1000 + seq}`,
        seq,
        tracking_token: randomToken(18),
        idempotency_key: `seed-${id}`,
        origin: 'WEB',
        customer_id: customer.id,
        customer_name: customer.name,
        customer_phone: customer.phone,
        fulfillment,
        status,
        payment_method: method,
        payment_status: cancelled ? (['PIX', 'CARD_ONLINE'].includes(method) ? 'REFUNDED' : 'FAILED') : 'PAID',
        subtotal_cents: subtotal,
        discount_cents: discount,
        delivery_fee_cents: fee,
        total_cents: subtotal - discount + fee,
        address: fulfillment === 'DELIVERY' ? JSON.stringify({ street: 'Rua Exemplo', number: String(10 + n), district: pick(districts), city: 'São Paulo', state: 'SP', zip: '01310-100' }) : null,
        zone_name: fulfillment === 'DELIVERY' ? 'Região central' : null,
        estimated_min: 45,
        estimated_max: 55,
        promised_at: at(55),
        cost_cents: cost,
        cancel_reason: cancelled ? pick(reasons) : null,
        created_at: created.toISOString(),
        updated_at: at(cancelled ? 4 : 50),
        confirmed_at: cancelled ? null : at(2),
        preparation_started_at: cancelled ? null : at(4),
        ready_at: cancelled ? null : at(22 + Math.floor(rnd() * 10)),
        dispatched_at: cancelled || fulfillment === 'PICKUP' ? null : at(30),
        completed_at: cancelled ? null : at(38 + Math.floor(rnd() * 25)),
        cancelled_at: cancelled ? at(4) : null,
      })
      for (const l of lines) {
        db.insert('order_items', { order_id: id, product_id: l.p.id, category_id: l.p.category_id, name: l.p.name, unit_price_cents: l.p.price_cents, quantity: l.q, total_cents: l.p.price_cents * l.q, unit_cost_cents: costs.get(l.p.id) ?? null, ready: 1 })
      }
      db.insert('order_events', { order_id: id, type: 'CREATED', to_status: 'PENDING_ACCEPTANCE', actor_type: 'SYSTEM', actor_name: 'Seed', created_at: created.toISOString() })
      db.insert('order_events', { order_id: id, type: 'STATUS_CHANGED', from_status: 'PENDING_ACCEPTANCE', to_status: status, actor_type: 'SYSTEM', actor_name: 'Seed', reason: cancelled ? 'Dados de demonstração' : null, created_at: at(cancelled ? 4 : 50) })
    }
  }
}
