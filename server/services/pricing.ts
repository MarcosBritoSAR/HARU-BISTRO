import type { Fulfillment, PaymentMethod } from '../../shared/domain.ts'
import { db, parseJson } from '../db.ts'
import { effectivePrice, loadOptionGroups, productAvailability, type ProductRow } from './catalog.ts'
import { activeOrdersInSlot, paymentMethods, productionQueueSize, storeOpenStatus, type StoreRow } from './store.ts'

export type CartLineInput = { productId: number; quantity: number; optionIds?: number[]; notes?: string }
export type AddressInput = {
  street: string
  number: string
  complement?: string | null
  district: string
  city: string
  state: string
  zip: string
  reference?: string | null
}
export type QuoteInput = {
  items: CartLineInput[]
  fulfillment: Fulfillment
  address?: AddressInput | null
  couponCode?: string | null
  customerPhone?: string | null
  paymentMethod?: PaymentMethod | null
}

export type QuoteIssue = { code: string; message: string; field?: string; productId?: number; lineIndex?: number }

export type QuotedLine = {
  productId: number
  categoryId: number
  name: string
  quantity: number
  unitPriceCents: number
  optionsPriceCents: number
  totalCents: number
  options: { groupName: string; optionId: number; name: string; priceCents: number }[]
  allergens: string[]
  notes: string | null
  unitCostCents: number | null
}

export type DeliveryZoneRow = {
  id: number
  name: string
  kind: 'DISTRICT' | 'ZIP_RANGE'
  districts: string
  zip_start: string | null
  zip_end: string | null
  fee_cents: number
  free_above_cents: number | null
  min_order_cents: number
  extra_minutes: number
  active: number
}

export type CouponRow = {
  id: number
  code: string
  description: string | null
  type: 'PERCENT' | 'FIXED' | 'FREE_DELIVERY'
  value: number
  max_discount_cents: number | null
  min_order_cents: number
  max_uses: number | null
  max_uses_per_customer: number | null
  first_order_only: number
  category_ids: string
  starts_at: string | null
  ends_at: string | null
  active: number
}

export const normalizeText = (v: string) =>
  v.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()
export const onlyDigits = (v: string) => v.replace(/\D/g, '')

export function normalizePhone(raw: string) {
  let digits = onlyDigits(raw)
  if (digits.startsWith('55') && digits.length >= 12) digits = digits.slice(2)
  if (digits.length !== 10 && digits.length !== 11) return null
  const ddd = Number(digits.slice(0, 2))
  if (ddd < 11 || ddd > 99) return null
  if (digits.length === 11 && digits[2] !== '9') return null
  return `+55${digits}`
}

export function findZone(storeId: number, address: AddressInput): DeliveryZoneRow | null {
  const zones = db.all<DeliveryZoneRow>('SELECT * FROM delivery_zones WHERE store_id = ? AND active = 1 ORDER BY position, id', storeId)
  const district = normalizeText(address.district)
  const zip = onlyDigits(address.zip)
  for (const zone of zones) {
    if (zone.kind === 'DISTRICT') {
      const list = parseJson<string[]>(zone.districts, []).map(normalizeText)
      if (list.includes(district)) return zone
    } else if (zone.zip_start && zone.zip_end && zip.length === 8) {
      const start = onlyDigits(zone.zip_start).padEnd(8, '0')
      const end = onlyDigits(zone.zip_end).padEnd(8, '9')
      if (zip >= start && zip <= end) return zone
    }
  }
  return null
}

function couponUses(couponId: number, phone?: string | null) {
  const total = db.get<{ n: number }>(
    `SELECT COUNT(*) n FROM coupon_redemptions WHERE coupon_id = ? AND status IN ('RESERVED','CONFIRMED')`,
    couponId,
  )?.n ?? 0
  const byCustomer = phone
    ? db.get<{ n: number }>(
        `SELECT COUNT(*) n FROM coupon_redemptions WHERE coupon_id = ? AND customer_phone = ? AND status IN ('RESERVED','CONFIRMED')`,
        couponId,
        phone,
      )?.n ?? 0
    : 0
  return { total, byCustomer }
}

function hasPreviousOrders(storeId: number, phone: string) {
  return !!db.get(
    `SELECT 1 FROM orders WHERE store_id = ? AND customer_phone = ? AND status NOT IN ('CANCELLED','REFUSED','FAILED') LIMIT 1`,
    storeId,
    phone,
  )
}

/** Calcula unidades de cada insumo necessárias para as linhas. */
export function inventoryNeeds(lines: { productId: number; quantity: number }[]) {
  const needs = new Map<number, number>()
  for (const line of lines) {
    const recipe = db.all<{ inventory_item_id: number; quantity: number }>(
      'SELECT inventory_item_id, quantity FROM recipe_items WHERE product_id = ?',
      line.productId,
    )
    for (const r of recipe) needs.set(r.inventory_item_id, (needs.get(r.inventory_item_id) ?? 0) + r.quantity * line.quantity)
  }
  return needs
}

export function recipeUnitCost(productId: number) {
  const row = db.get<{ cost: number | null; n: number }>(
    `SELECT SUM(r.quantity * i.unit_cost_cents) cost, COUNT(*) n FROM recipe_items r
     JOIN inventory_items i ON i.id = r.inventory_item_id WHERE r.product_id = ?`,
    productId,
  )
  return row && row.n > 0 && row.cost != null ? Math.round(row.cost) : null
}

/**
 * Recalcula o pedido inteiro no servidor (RF-020, RF-021, RF-026..RF-030).
 * Nunca confia em preço vindo do cliente.
 */
export function quote(store: StoreRow, input: QuoteInput, at = new Date()) {
  const issues: QuoteIssue[] = []
  const lines: QuotedLine[] = []

  const status = storeOpenStatus(store, at)
  if (!status.open) issues.push({ code: 'STORE_CLOSED', message: 'A loja está fechada no momento.' })
  else if (store.paused) issues.push({ code: 'STORE_PAUSED', message: status.reason ?? 'Pedidos pausados no momento.' })

  if (input.fulfillment === 'DELIVERY' && !store.delivery_enabled)
    issues.push({ code: 'DELIVERY_DISABLED', message: 'Entrega indisponível no momento.', field: 'fulfillment' })
  if (input.fulfillment === 'PICKUP' && !store.pickup_enabled)
    issues.push({ code: 'PICKUP_DISABLED', message: 'Retirada indisponível no momento.', field: 'fulfillment' })
  if (input.paymentMethod && !paymentMethods(store).includes(input.paymentMethod))
    issues.push({ code: 'PAYMENT_METHOD_UNAVAILABLE', message: 'Forma de pagamento indisponível.', field: 'payment' })

  if (!input.items.length) issues.push({ code: 'EMPTY_CART', message: 'Seu carrinho está vazio.' })

  const productIds = [...new Set(input.items.map((i) => i.productId))]
  const products = productIds.length
    ? db.all<ProductRow>(
        `SELECT * FROM products WHERE store_id = ? AND id IN (${productIds.map(() => '?').join(',')})`,
        store.id,
        ...productIds,
      )
    : []
  const groupsByProduct = loadOptionGroups(productIds)

  input.items.forEach((item, lineIndex) => {
    const product = products.find((p) => p.id === item.productId)
    if (!product) {
      issues.push({ code: 'PRODUCT_NOT_FOUND', message: 'Um item do carrinho não existe mais.', productId: item.productId, lineIndex })
      return
    }
    const availability = productAvailability(product, store, at)
    if (!availability.available) {
      issues.push({
        code: 'PRODUCT_UNAVAILABLE',
        message: `${product.name}: ${availability.reason ?? 'indisponível'}.`,
        productId: product.id,
        lineIndex,
      })
    }
    const quantity = Math.floor(item.quantity)
    if (quantity < 1 || quantity > 50) {
      issues.push({ code: 'INVALID_QUANTITY', message: `${product.name}: quantidade inválida.`, productId: product.id, lineIndex })
      return
    }

    // Valida grupos de adicionais (mínimo/máximo/obrigatório) — RF-013.
    const groups = groupsByProduct.get(product.id) ?? []
    const chosen = [...new Set(item.optionIds ?? [])]
    const options: QuotedLine['options'] = []
    const allOptionIds = new Set(groups.flatMap((g) => g.options.map((o) => o.id)))
    if (chosen.some((id) => !allOptionIds.has(id)))
      issues.push({ code: 'INVALID_OPTION', message: `${product.name}: adicional inválido.`, productId: product.id, lineIndex })
    for (const group of groups) {
      const selected = group.options.filter((o) => chosen.includes(o.id))
      if (selected.some((o) => !o.active))
        issues.push({ code: 'OPTION_UNAVAILABLE', message: `${product.name}: um adicional ficou indisponível.`, productId: product.id, lineIndex })
      if (selected.length < group.min_select)
        issues.push({
          code: 'OPTION_MIN',
          message: `${product.name}: escolha ao menos ${group.min_select} em "${group.name}".`,
          productId: product.id,
          lineIndex,
        })
      if (group.max_select > 0 && selected.length > group.max_select)
        issues.push({
          code: 'OPTION_MAX',
          message: `${product.name}: escolha no máximo ${group.max_select} em "${group.name}".`,
          productId: product.id,
          lineIndex,
        })
      for (const o of selected) options.push({ groupName: group.name, optionId: o.id, name: o.name, priceCents: o.price_cents })
    }

    const unit = effectivePrice(product, at).price
    const optionsPrice = options.reduce((s, o) => s + o.priceCents, 0)
    const notes = item.notes?.trim().slice(0, 200) || null
    const recipeCost = recipeUnitCost(product.id)
    lines.push({
      productId: product.id,
      categoryId: product.category_id,
      name: product.name,
      quantity,
      unitPriceCents: unit,
      optionsPriceCents: optionsPrice,
      totalCents: (unit + optionsPrice) * quantity,
      options,
      allergens: parseJson<string[]>(product.allergens, []),
      notes,
      unitCostCents: recipeCost ?? product.cost_cents,
    })
  })

  // Estoque agregado do carrinho inteiro (vários itens podem usar o mesmo insumo).
  if (!store.allow_negative_stock && lines.length) {
    const needs = inventoryNeeds(lines)
    for (const [itemId, qty] of needs) {
      const inv = db.get<{ name: string; stock_qty: number }>('SELECT name, stock_qty FROM inventory_items WHERE id = ?', itemId)
      if (inv && inv.stock_qty + 1e-9 < qty) {
        issues.push({
          code: 'INSUFFICIENT_STOCK',
          message: 'Alguns itens não têm estoque suficiente para a quantidade escolhida.',
        })
        break
      }
    }
  }

  const subtotal = lines.reduce((s, l) => s + l.totalCents, 0)

  // Área e taxa de entrega (RF-026, RF-027).
  let zone: DeliveryZoneRow | null = null
  let deliveryFee = 0
  if (input.fulfillment === 'DELIVERY') {
    if (!input.address) {
      issues.push({ code: 'ADDRESS_REQUIRED', message: 'Informe o endereço de entrega.', field: 'address' })
    } else {
      zone = findZone(store.id, input.address)
      if (!zone) {
        issues.push({
          code: 'DELIVERY_AREA_UNAVAILABLE',
          message: 'Ainda não entregamos neste endereço. Você pode escolher retirada.',
          field: 'address',
        })
      } else {
        deliveryFee = zone.free_above_cents != null && subtotal >= zone.free_above_cents ? 0 : zone.fee_cents
        if (subtotal < zone.min_order_cents)
          issues.push({
            code: 'ZONE_MIN_ORDER',
            message: `Pedido mínimo para ${zone.name}: ${(zone.min_order_cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}.`,
          })
      }
    }
  }

  if (subtotal > 0 && subtotal < store.min_order_cents)
    issues.push({
      code: 'MIN_ORDER',
      message: `O pedido mínimo é ${(store.min_order_cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}.`,
    })

  // Cupom (RF-029).
  let discount = 0
  let coupon: CouponRow | null = null
  let couponMessage: string | null = null
  if (input.couponCode?.trim()) {
    const code = input.couponCode.trim().toUpperCase()
    const found = db.get<CouponRow>('SELECT * FROM coupons WHERE store_id = ? AND code = ?', store.id, code)
    const now = at.toISOString()
    const phone = input.customerPhone ? normalizePhone(input.customerPhone) : null
    let invalid: string | null = null
    if (!found || !found.active) invalid = 'Cupom inválido.'
    else if (found.starts_at && now < found.starts_at) invalid = 'Este cupom ainda não está válido.'
    else if (found.ends_at && now > found.ends_at) invalid = 'Este cupom expirou.'
    else if (subtotal < found.min_order_cents)
      invalid = `Cupom válido para pedidos a partir de ${(found.min_order_cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}.`
    else {
      const uses = couponUses(found.id, phone)
      if (found.max_uses != null && uses.total >= found.max_uses) invalid = 'Este cupom atingiu o limite de usos.'
      else if (found.max_uses_per_customer != null && phone && uses.byCustomer >= found.max_uses_per_customer)
        invalid = 'Você já utilizou este cupom.'
      else if (found.first_order_only && phone && hasPreviousOrders(store.id, phone)) invalid = 'Cupom válido apenas para o primeiro pedido.'
      else if (found.type === 'FREE_DELIVERY' && input.fulfillment !== 'DELIVERY') invalid = 'Cupom de frete grátis válido apenas para entrega.'
    }
    if (invalid || !found) {
      issues.push({ code: 'COUPON_INVALID', message: invalid ?? 'Cupom inválido.', field: 'coupon' })
    } else {
      coupon = found
      const categoryIds = parseJson<number[]>(found.category_ids, [])
      const eligible = categoryIds.length
        ? lines.filter((l) => categoryIds.includes(l.categoryId)).reduce((s, l) => s + l.totalCents, 0)
        : subtotal
      if (found.type === 'PERCENT') discount = Math.round((eligible * found.value) / 100)
      else if (found.type === 'FIXED') discount = found.value
      else if (found.type === 'FREE_DELIVERY') {
        discount = 0
        deliveryFee = 0
      }
      if (found.max_discount_cents != null) discount = Math.min(discount, found.max_discount_cents)
      discount = Math.min(discount, eligible)
      couponMessage = found.description ?? `Cupom ${found.code} aplicado`
    }
  }

  // Capacidade (RF-058).
  if (store.capacity_per_slot > 0 && activeOrdersInSlot(store, at) >= store.capacity_per_slot)
    issues.push({
      code: 'STORE_AT_CAPACITY',
      message: 'Estamos com muitos pedidos agora. Tente novamente em alguns minutos.',
    })

  // Promessa de entrega (RF-028).
  const queueExtra = Math.floor(productionQueueSize(store.id) / 4) * 5
  const prep = store.base_prep_minutes + store.extra_minutes + queueExtra
  const estimateMin = input.fulfillment === 'DELIVERY' ? prep + store.base_delivery_minutes + (zone?.extra_minutes ?? 0) : prep
  const estimateMax = estimateMin + 10

  const total = Math.max(0, subtotal - discount + deliveryFee)
  return {
    ok: issues.length === 0,
    issues,
    lines,
    zone: zone ? { id: zone.id, name: zone.name } : null,
    coupon: coupon ? { id: coupon.id, code: coupon.code, message: couponMessage } : null,
    totals: { subtotal, discount, deliveryFee, total, currency: 'BRL' },
    estimate: { min: estimateMin, max: estimateMax },
    storeStatus: status,
  }
}

export type Quote = ReturnType<typeof quote>
