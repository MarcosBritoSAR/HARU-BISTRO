import { db, parseJson } from '../db.ts'
import { localParts, timeToMinutes } from '../lib/time.ts'
import type { StoreRow } from './store.ts'

export type ProductRow = {
  id: number
  store_id: number
  category_id: number
  name: string
  slug: string
  description: string | null
  image_url: string | null
  sku: string | null
  price_cents: number
  promo_price_cents: number | null
  promo_starts_at: string | null
  promo_ends_at: string | null
  cost_cents: number | null
  tags: string
  allergens: string
  status: 'ACTIVE' | 'PAUSED' | 'HIDDEN'
  featured: number
  position: number
  available_days: string
  available_from: string | null
  available_to: string | null
  serves: number | null
  pieces: number | null
  version: number
  archived_at: string | null
}

export type OptionGroupRow = { id: number; product_id: number; name: string; min_select: number; max_select: number; position: number }
export type OptionRow = { id: number; group_id: number; name: string; price_cents: number; active: number; position: number }
export type CategoryRow = { id: number; name: string; slug: string; position: number; visible: number }

export function effectivePrice(p: ProductRow, at = new Date()) {
  if (p.promo_price_cents == null || p.promo_price_cents >= p.price_cents) return { price: p.price_cents, promo: false }
  const now = at.toISOString()
  if (p.promo_starts_at && now < p.promo_starts_at) return { price: p.price_cents, promo: false }
  if (p.promo_ends_at && now > p.promo_ends_at) return { price: p.price_cents, promo: false }
  return { price: p.promo_price_cents, promo: true }
}

/** Quantas unidades a ficha técnica permite produzir (null = sem ficha técnica / não controla). */
export function stockCapacity(productId: number): number | null {
  const rows = db.all<{ quantity: number; stock_qty: number; active: number }>(
    `SELECT r.quantity, i.stock_qty, i.active FROM recipe_items r
     JOIN inventory_items i ON i.id = r.inventory_item_id WHERE r.product_id = ?`,
    productId,
  )
  if (!rows.length) return null
  let min = Infinity
  for (const r of rows) {
    if (r.quantity <= 0) continue
    min = Math.min(min, Math.floor((r.stock_qty + 1e-9) / r.quantity))
  }
  return min === Infinity ? null : Math.max(0, min)
}

export type Availability = { available: boolean; reason: string | null; stockLeft: number | null }

/** Disponibilidade global, por dia/horário e por estoque (RF-012). */
export function productAvailability(p: ProductRow, store: StoreRow, at = new Date()): Availability {
  if (p.archived_at || p.status === 'HIDDEN') return { available: false, reason: 'Indisponível', stockLeft: null }
  if (p.status === 'PAUSED') return { available: false, reason: 'Indisponível no momento', stockLeft: null }
  const local = localParts(at, store.timezone)
  const days = parseJson<number[]>(p.available_days, [0, 1, 2, 3, 4, 5, 6])
  if (!days.includes(local.weekday)) return { available: false, reason: 'Não disponível hoje', stockLeft: null }
  if (p.available_from && p.available_to) {
    const from = timeToMinutes(p.available_from)
    const to = timeToMinutes(p.available_to)
    const inWindow = to > from ? local.minutes >= from && local.minutes < to : local.minutes >= from || local.minutes < to
    if (!inWindow) return { available: false, reason: `Disponível das ${p.available_from} às ${p.available_to}`, stockLeft: null }
  }
  const stockLeft = store.allow_negative_stock ? null : stockCapacity(p.id)
  if (stockLeft !== null && stockLeft <= 0) return { available: false, reason: 'Esgotado', stockLeft: 0 }
  return { available: true, reason: null, stockLeft }
}

export function loadOptionGroups(productIds: number[]) {
  if (!productIds.length) return new Map<number, (OptionGroupRow & { options: OptionRow[] })[]>()
  const marks = productIds.map(() => '?').join(',')
  const groups = db.all<OptionGroupRow>(`SELECT * FROM option_groups WHERE product_id IN (${marks}) ORDER BY position, id`, ...productIds)
  const groupIds = groups.map((g) => g.id)
  const options = groupIds.length
    ? db.all<OptionRow>(
        `SELECT * FROM options WHERE group_id IN (${groupIds.map(() => '?').join(',')}) ORDER BY position, id`,
        ...groupIds,
      )
    : []
  const map = new Map<number, (OptionGroupRow & { options: OptionRow[] })[]>()
  for (const g of groups) {
    const list = map.get(g.product_id) ?? []
    list.push({ ...g, options: options.filter((o) => o.group_id === g.id) })
    map.set(g.product_id, list)
  }
  return map
}

/** Cardápio publicado para o cliente. */
export function publicCatalog(store: StoreRow) {
  const categories = db.all<CategoryRow>(
    'SELECT id, name, slug, position, visible FROM categories WHERE store_id = ? AND visible = 1 ORDER BY position, id',
    store.id,
  )
  const products = db.all<ProductRow>(
    `SELECT * FROM products WHERE store_id = ? AND archived_at IS NULL AND status != 'HIDDEN' ORDER BY position, id`,
    store.id,
  )
  const groups = loadOptionGroups(products.map((p) => p.id))
  const now = new Date()
  const items = products
    .map((p) => {
      const availability = productAvailability(p, store, now)
      const price = effectivePrice(p, now)
      return {
        id: p.id,
        categoryId: p.category_id,
        name: p.name,
        slug: p.slug,
        description: p.description,
        imageUrl: p.image_url,
        priceCents: price.price,
        originalPriceCents: price.promo ? p.price_cents : null,
        tags: parseJson<string[]>(p.tags, []),
        allergens: parseJson<string[]>(p.allergens, []),
        featured: !!p.featured,
        serves: p.serves,
        pieces: p.pieces,
        available: availability.available,
        unavailableReason: availability.reason,
        stockLeft: availability.stockLeft !== null && availability.stockLeft <= 5 ? availability.stockLeft : null,
        optionGroups: (groups.get(p.id) ?? []).map((g) => ({
          id: g.id,
          name: g.name,
          min: g.min_select,
          max: g.max_select,
          options: g.options.filter((o) => o.active).map((o) => ({ id: o.id, name: o.name, priceCents: o.price_cents })),
        })),
      }
    })
    .filter((p) => p.available || !store.hide_out_of_stock)
  const visibleCategoryIds = new Set(items.map((i) => i.categoryId))
  return {
    categories: categories
      .filter((c) => visibleCategoryIds.has(c.id))
      .map((c) => ({ id: c.id, name: c.name, slug: c.slug })),
    products: items.filter((i) => categories.some((c) => c.id === i.categoryId)),
  }
}
