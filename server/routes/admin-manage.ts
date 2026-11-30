import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { PAYMENT_METHODS, ROLES } from '../../shared/domain.ts'
import { config } from '../config.ts'
import { db, parseJson, tx } from '../db.ts'
import { hashPassword, randomToken } from '../lib/crypto.ts'
import { badRequest, businessRule, conflict, notFound } from '../lib/errors.ts'
import { localParts, nowIso } from '../lib/time.ts'
import { parse, requireStaff, zCents, zDate, zRequired, zText, zTime } from '../http.ts'
import { audit } from '../services/audit.ts'
import { revokeAllUserSessions } from '../services/auth.ts'
import { addCashMovement, closeCash, currentSession, listSessions, openCash, sessionSummary } from '../services/cash.ts'
import { loadOptionGroups, productAvailability, type ProductRow } from '../services/catalog.ts'
import { manualMovement, type InventoryItemRow } from '../services/inventory.ts'
import { removeStoreImage, saveStoreImage } from '../services/media.ts'
import { processOutbox, retryEvent } from '../services/outbox.ts'
import { recipeUnitCost } from '../services/pricing.ts'
import { ordersCsv, salesReport } from '../services/reports.ts'
import { getExceptions, getHours, getStore, paymentMethods } from '../services/store.ts'
import { anonymizeCustomer } from './public.ts'

const slugify = (v: string) =>
  v
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80) || 'item'

function uniqueSlug(table: 'products' | 'categories', storeId: number, base: string, exceptId?: number) {
  let slug = slugify(base)
  let n = 1
  while (db.get(`SELECT 1 FROM ${table} WHERE store_id = ? AND slug = ? AND id != ?`, storeId, slug, exceptId ?? 0)) slug = `${slugify(base)}-${++n}`
  return slug
}

const optionGroupSchema = z.object({
  id: z.number().int().positive().optional(),
  name: zRequired(60, 'Nome do grupo'),
  min: z.number().int().min(0).max(20),
  max: z.number().int().min(1).max(30),
  options: z
    .array(
      z.object({
        id: z.number().int().positive().optional(),
        name: zRequired(60, 'Nome do adicional'),
        priceCents: zCents,
        active: z.boolean().default(true),
      }),
    )
    .min(1, 'Cada grupo precisa de ao menos uma opção.')
    .max(40),
})

const productSchema = z.object({
  categoryId: z.number().int().positive(),
  name: zRequired(80, 'Nome'),
  description: zText(500).nullish(),
  imageUrl: zText(500).nullish(),
  sku: zText(40).nullish(),
  priceCents: zCents.min(1, 'Preço deve ser maior que zero.'),
  promoPriceCents: zCents.nullish(),
  promoStartsAt: z.string().datetime({ offset: true }).nullish().or(z.literal('')),
  promoEndsAt: z.string().datetime({ offset: true }).nullish().or(z.literal('')),
  costCents: zCents.nullish(),
  tags: z.array(zText(30)).max(10).default([]),
  allergens: z.array(zText(30)).max(15).default([]),
  status: z.enum(['ACTIVE', 'PAUSED', 'HIDDEN']).default('ACTIVE'),
  featured: z.boolean().default(false),
  position: z.number().int().min(0).max(9999).default(0),
  availableDays: z.array(z.number().int().min(0).max(6)).min(1, 'Selecione ao menos um dia.').default([0, 1, 2, 3, 4, 5, 6]),
  availableFrom: zTime.nullish().or(z.literal('')),
  availableTo: zTime.nullish().or(z.literal('')),
  serves: z.number().int().min(1).max(50).nullish(),
  pieces: z.number().int().min(1).max(500).nullish(),
  optionGroups: z.array(optionGroupSchema).max(15).default([]),
  recipe: z.array(z.object({ inventoryItemId: z.number().int().positive(), quantity: z.number().positive().max(100000) })).max(40).default([]),
})

function productDto(p: ProductRow, store: ReturnType<typeof getStore>) {
  const groups = loadOptionGroups([p.id]).get(p.id) ?? []
  const recipe = db.all<{ inventory_item_id: number; quantity: number; name: string; unit: string }>(
    'SELECT r.inventory_item_id, r.quantity, i.name, i.unit FROM recipe_items r JOIN inventory_items i ON i.id = r.inventory_item_id WHERE r.product_id = ?',
    p.id,
  )
  const availability = productAvailability(p, store)
  return {
    id: p.id,
    categoryId: p.category_id,
    name: p.name,
    slug: p.slug,
    description: p.description,
    imageUrl: p.image_url,
    sku: p.sku,
    priceCents: p.price_cents,
    promoPriceCents: p.promo_price_cents,
    promoStartsAt: p.promo_starts_at,
    promoEndsAt: p.promo_ends_at,
    costCents: p.cost_cents,
    recipeCostCents: recipeUnitCost(p.id),
    tags: parseJson<string[]>(p.tags, []),
    allergens: parseJson<string[]>(p.allergens, []),
    status: p.status,
    featured: !!p.featured,
    position: p.position,
    availableDays: parseJson<number[]>(p.available_days, []),
    availableFrom: p.available_from,
    availableTo: p.available_to,
    serves: p.serves,
    pieces: p.pieces,
    version: p.version,
    available: availability.available,
    unavailableReason: availability.reason,
    stockLeft: availability.stockLeft,
    optionGroups: groups.map((g) => ({
      id: g.id,
      name: g.name,
      min: g.min_select,
      max: g.max_select,
      options: g.options.map((o) => ({ id: o.id, name: o.name, priceCents: o.price_cents, active: !!o.active })),
    })),
    recipe: recipe.map((r) => ({ inventoryItemId: r.inventory_item_id, quantity: r.quantity, name: r.name, unit: r.unit })),
  }
}

function saveProductChildren(productId: number, body: z.infer<typeof productSchema>, bumpRecipe: boolean) {
  for (const g of body.optionGroups) if (g.min > g.max) throw badRequest('INVALID_GROUP', `"${g.name}": mínimo maior que máximo.`)
  // Upsert por id mantém ids estáveis para carrinhos abertos.
  const existingGroups = db.all<{ id: number }>('SELECT id FROM option_groups WHERE product_id = ?', productId).map((g) => g.id)
  const keptGroups: number[] = []
  body.optionGroups.forEach((g, gi) => {
    let groupId = g.id && existingGroups.includes(g.id) ? g.id : 0
    if (groupId) db.update('option_groups', groupId, { name: g.name, min_select: g.min, max_select: g.max, position: gi })
    else groupId = db.insert('option_groups', { product_id: productId, name: g.name, min_select: g.min, max_select: g.max, position: gi })
    keptGroups.push(groupId)
    const existingOptions = db.all<{ id: number }>('SELECT id FROM options WHERE group_id = ?', groupId).map((o) => o.id)
    const keptOptions: number[] = []
    g.options.forEach((o, oi) => {
      if (o.id && existingOptions.includes(o.id)) {
        db.update('options', o.id, { name: o.name, price_cents: o.priceCents, active: o.active, position: oi })
        keptOptions.push(o.id)
      } else keptOptions.push(db.insert('options', { group_id: groupId, name: o.name, price_cents: o.priceCents, active: o.active, position: oi }))
    })
    for (const id of existingOptions) if (!keptOptions.includes(id)) db.run('DELETE FROM options WHERE id = ?', id)
  })
  for (const id of existingGroups) if (!keptGroups.includes(id)) db.run('DELETE FROM option_groups WHERE id = ?', id)

  // Ficha técnica versionada (RF-071).
  const prev = db.get<{ v: number | null }>('SELECT MAX(version) v FROM recipe_items WHERE product_id = ?', productId)?.v ?? 0
  db.run('DELETE FROM recipe_items WHERE product_id = ?', productId)
  const version = bumpRecipe ? prev + 1 : Math.max(prev, 1)
  for (const r of body.recipe) db.insert('recipe_items', { product_id: productId, inventory_item_id: r.inventoryItemId, quantity: r.quantity, version })
}

const zoneSchema = z.object({
  name: zRequired(60, 'Nome'),
  kind: z.enum(['DISTRICT', 'ZIP_RANGE']),
  districts: z.array(zRequired(80, 'Bairro')).max(200).default([]),
  zipStart: z.string().regex(/^\d{5}-?\d{3}$/, 'CEP inicial inválido.').nullish().or(z.literal('')),
  zipEnd: z.string().regex(/^\d{5}-?\d{3}$/, 'CEP final inválido.').nullish().or(z.literal('')),
  feeCents: zCents,
  freeAboveCents: zCents.nullish(),
  minOrderCents: zCents.default(0),
  extraMinutes: z.number().int().min(0).max(180).default(0),
  active: z.boolean().default(true),
  position: z.number().int().min(0).default(0),
})

const couponSchema = z.object({
  code: z.string().trim().min(3).max(30).regex(/^[A-Za-z0-9_-]+$/, 'Use apenas letras, números, - e _.').transform((s) => s.toUpperCase()),
  description: zText(120).nullish(),
  type: z.enum(['PERCENT', 'FIXED', 'FREE_DELIVERY']),
  value: z.number().int().min(0).max(10_000_000),
  maxDiscountCents: zCents.nullish(),
  minOrderCents: zCents.default(0),
  maxUses: z.number().int().min(1).nullish(),
  maxUsesPerCustomer: z.number().int().min(1).nullish(),
  firstOrderOnly: z.boolean().default(false),
  categoryIds: z.array(z.number().int().positive()).default([]),
  startsAt: z.string().datetime({ offset: true }).nullish().or(z.literal('')),
  endsAt: z.string().datetime({ offset: true }).nullish().or(z.literal('')),
  active: z.boolean().default(true),
})

const emptyToNull = <T>(v: T | '' | null | undefined) => (v === '' || v === undefined ? null : v)

export async function adminManageRoutes(app: FastifyInstance) {
  // ================= Cardápio =================
  app.get('/v1/admin/categories', async (req) => {
    const { user } = requireStaff(req, 'orders.view')
    return db.all(
      `SELECT c.id, c.name, c.slug, c.position, c.visible,
              (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id AND p.archived_at IS NULL) productCount
       FROM categories c WHERE c.store_id = ? ORDER BY c.position, c.id`,
      user.store_id,
    )
  })

  app.post('/v1/admin/categories', async (req) => {
    const { actor, user } = requireStaff(req, 'catalog.manage')
    const body = parse(z.object({ name: zRequired(60, 'Nome'), visible: z.boolean().default(true), position: z.number().int().min(0).optional() }), req.body)
    const pos = body.position ?? (db.get<{ p: number | null }>('SELECT MAX(position) p FROM categories WHERE store_id = ?', user.store_id)?.p ?? 0) + 1
    const id = db.insert('categories', { store_id: user.store_id, name: body.name, slug: uniqueSlug('categories', user.store_id, body.name), position: pos, visible: body.visible, created_at: nowIso(), updated_at: nowIso() })
    audit(actor, 'category.create', 'category', id, undefined, body)
    return { id }
  })

  app.patch('/v1/admin/categories/:id', async (req) => {
    const { actor, user } = requireStaff(req, 'catalog.manage')
    const id = Number((req.params as { id: string }).id)
    const body = parse(z.object({ name: zRequired(60, 'Nome').optional(), visible: z.boolean().optional(), position: z.number().int().min(0).optional() }), req.body)
    const before = db.get('SELECT * FROM categories WHERE id = ? AND store_id = ?', id, user.store_id)
    if (!before) throw notFound()
    db.update('categories', id, { ...body, updated_at: nowIso() })
    audit(actor, 'category.update', 'category', id, before, body)
    return { ok: true }
  })

  app.delete('/v1/admin/categories/:id', async (req) => {
    const { actor, user } = requireStaff(req, 'catalog.manage')
    const id = Number((req.params as { id: string }).id)
    const count = db.get<{ n: number }>('SELECT COUNT(*) n FROM products WHERE category_id = ?', id)?.n ?? 0
    if (count) throw businessRule('CATEGORY_NOT_EMPTY', 'Mova ou arquive os produtos desta categoria antes de excluí-la. Você pode ocultá-la.')
    db.run('DELETE FROM categories WHERE id = ? AND store_id = ?', id, user.store_id)
    audit(actor, 'category.delete', 'category', id)
    return { ok: true }
  })

  app.get('/v1/admin/products', async (req) => {
    const { user } = requireStaff(req, 'orders.view')
    const store = getStore(user.store_id)
    const rows = db.all<ProductRow>('SELECT * FROM products WHERE store_id = ? AND archived_at IS NULL ORDER BY category_id, position, id', user.store_id)
    return rows.map((p) => productDto(p, store))
  })

  app.post('/v1/admin/products', async (req) => {
    const { actor, user } = requireStaff(req, 'catalog.manage')
    const body = parse(productSchema, req.body)
    if (!db.get('SELECT 1 FROM categories WHERE id = ? AND store_id = ?', body.categoryId, user.store_id)) throw badRequest('INVALID_CATEGORY', 'Categoria inválida.')
    const id = tx(() => {
      const now = nowIso()
      const productId = db.insert('products', {
        store_id: user.store_id,
        category_id: body.categoryId,
        name: body.name,
        slug: uniqueSlug('products', user.store_id, body.name),
        description: body.description ?? null,
        image_url: body.imageUrl || null,
        sku: body.sku || null,
        price_cents: body.priceCents,
        promo_price_cents: body.promoPriceCents ?? null,
        promo_starts_at: emptyToNull(body.promoStartsAt),
        promo_ends_at: emptyToNull(body.promoEndsAt),
        cost_cents: body.costCents ?? null,
        tags: body.tags,
        allergens: body.allergens,
        status: body.status,
        featured: body.featured,
        position: body.position,
        available_days: body.availableDays,
        available_from: emptyToNull(body.availableFrom),
        available_to: emptyToNull(body.availableTo),
        serves: body.serves ?? null,
        pieces: body.pieces ?? null,
        created_at: now,
        updated_at: now,
      })
      saveProductChildren(productId, body, true)
      audit(actor, 'product.create', 'product', productId, undefined, body)
      return productId
    })
    return { id }
  })

  app.put('/v1/admin/products/:id', async (req) => {
    const { actor, user } = requireStaff(req, 'catalog.manage')
    const id = Number((req.params as { id: string }).id)
    const body = parse(productSchema.extend({ version: z.number().int().optional() }), req.body)
    const store = getStore(user.store_id)
    tx(() => {
      const before = db.get<ProductRow>('SELECT * FROM products WHERE id = ? AND store_id = ?', id, user.store_id)
      if (!before) throw notFound()
      if (body.version !== undefined && body.version !== before.version) throw conflict('VERSION_CONFLICT', 'Este produto foi alterado por outra pessoa. Recarregue a página.')
      const beforeDto = productDto(before, store)
      const recipeChanged = JSON.stringify(beforeDto.recipe.map((r) => [r.inventoryItemId, r.quantity])) !== JSON.stringify(body.recipe.map((r) => [r.inventoryItemId, r.quantity]))
      db.update('products', id, {
        category_id: body.categoryId,
        name: body.name,
        slug: before.name === body.name ? before.slug : uniqueSlug('products', user.store_id, body.name, id),
        description: body.description ?? null,
        image_url: body.imageUrl || null,
        sku: body.sku || null,
        price_cents: body.priceCents,
        promo_price_cents: body.promoPriceCents ?? null,
        promo_starts_at: emptyToNull(body.promoStartsAt),
        promo_ends_at: emptyToNull(body.promoEndsAt),
        cost_cents: body.costCents ?? null,
        tags: body.tags,
        allergens: body.allergens,
        status: body.status,
        featured: body.featured,
        position: body.position,
        available_days: body.availableDays,
        available_from: emptyToNull(body.availableFrom),
        available_to: emptyToNull(body.availableTo),
        serves: body.serves ?? null,
        pieces: body.pieces ?? null,
        version: before.version + 1,
        updated_at: nowIso(),
      })
      saveProductChildren(id, body, recipeChanged)
      // Alteração de preço é sempre auditada (RNF-012). Pedidos antigos mantêm o snapshot (RF-017).
      audit(actor, before.price_cents !== body.priceCents ? 'product.price_change' : 'product.update', 'product', id, beforeDto, body)
    })
    return { ok: true }
  })

  app.patch('/v1/admin/products/:id/status', async (req) => {
    const { actor, user } = requireStaff(req, 'store.pause')
    const id = Number((req.params as { id: string }).id)
    const body = parse(z.object({ status: z.enum(['ACTIVE', 'PAUSED', 'HIDDEN']) }), req.body)
    const before = db.get<ProductRow>('SELECT * FROM products WHERE id = ? AND store_id = ?', id, user.store_id)
    if (!before) throw notFound()
    if (body.status === 'HIDDEN') requireStaff(req, 'catalog.manage')
    db.update('products', id, { status: body.status, version: before.version + 1, updated_at: nowIso() })
    audit(actor, 'product.availability', 'product', id, { status: before.status }, { status: body.status })
    return { ok: true }
  })

  app.delete('/v1/admin/products/:id', async (req) => {
    const { actor, user } = requireStaff(req, 'catalog.manage')
    const id = Number((req.params as { id: string }).id)
    // Arquivamento (soft delete): pedidos históricos continuam referenciando o produto.
    const changed = db.run('UPDATE products SET archived_at = ?, status = ? WHERE id = ? AND store_id = ?', nowIso(), 'HIDDEN', id, user.store_id).changes
    if (!changed) throw notFound()
    audit(actor, 'product.archive', 'product', id)
    return { ok: true }
  })

  // Upload de imagem (RF-016): valida tipo e tamanho; armazenamento local compatível com troca por S3.
  app.post('/v1/admin/uploads', { bodyLimit: 4 * 1024 * 1024 }, async (req) => {
    const { actor } = requireStaff(req, 'catalog.manage')
    const body = parse(z.object({ filename: zText(120), dataUrl: z.string().max(4 * 1024 * 1024) }), req.body)
    const match = body.dataUrl.match(/^data:(image\/(png|jpeg|webp));base64,(.+)$/)
    if (!match) throw badRequest('INVALID_FILE', 'Envie uma imagem PNG, JPG ou WEBP.')
    const buffer = Buffer.from(match[3], 'base64')
    if (buffer.length > 2.5 * 1024 * 1024) throw badRequest('FILE_TOO_LARGE', 'A imagem deve ter no máximo 2,5 MB.')
    const ext = match[2] === 'jpeg' ? 'jpg' : match[2]
    const dir = join(config.dataDir, 'uploads')
    mkdirSync(dir, { recursive: true })
    const name = `${Date.now()}-${randomToken(6)}.${ext}`
    writeFileSync(join(dir, name), buffer)
    audit(actor, 'upload.create', 'upload', name)
    return { url: `/uploads/${name}` }
  })

  // ================= Estoque =================
  app.get('/v1/admin/inventory', async (req) => {
    const { user } = requireStaff(req, 'inventory.manage')
    return db
      .all<InventoryItemRow>('SELECT * FROM inventory_items WHERE store_id = ? ORDER BY active DESC, name', user.store_id)
      .map((i) => ({
        id: i.id,
        name: i.name,
        unit: i.unit,
        stockQty: i.stock_qty,
        minQty: i.min_qty,
        unitCostCents: i.unit_cost_cents,
        supplier: i.supplier,
        perishable: !!i.perishable,
        active: !!i.active,
        low: i.stock_qty <= i.min_qty,
        usedBy: db.get<{ n: number }>('SELECT COUNT(DISTINCT product_id) n FROM recipe_items WHERE inventory_item_id = ?', i.id)?.n ?? 0,
      }))
  })

  const inventorySchema = z.object({
    name: zRequired(80, 'Nome'),
    unit: z.enum(['g', 'kg', 'ml', 'l', 'un', 'folha', 'pct']),
    minQty: z.number().min(0).max(1_000_000),
    unitCostCents: z.number().int().min(0).max(10_000_000),
    supplier: zText(80).nullish(),
    perishable: z.boolean().default(false),
    active: z.boolean().default(true),
  })

  app.post('/v1/admin/inventory', async (req) => {
    const { actor, user } = requireStaff(req, 'inventory.manage')
    const body = parse(inventorySchema.extend({ initialQty: z.number().min(0).max(1_000_000).default(0) }), req.body)
    const id = tx(() => {
      const itemId = db.insert('inventory_items', {
        store_id: user.store_id,
        name: body.name,
        unit: body.unit,
        stock_qty: 0,
        min_qty: body.minQty,
        unit_cost_cents: body.unitCostCents,
        supplier: body.supplier ?? null,
        perishable: body.perishable,
        active: body.active,
        created_at: nowIso(),
        updated_at: nowIso(),
      })
      audit(actor, 'inventory.create', 'inventory_item', itemId, undefined, body)
      if (body.initialQty > 0) manualMovement(actor, itemId, 'IN', body.initialQty, 'Saldo inicial', body.unitCostCents)
      return itemId
    })
    return { id }
  })

  app.patch('/v1/admin/inventory/:id', async (req) => {
    const { actor, user } = requireStaff(req, 'inventory.manage')
    const id = Number((req.params as { id: string }).id)
    const body = parse(inventorySchema.partial(), req.body)
    const before = db.get('SELECT * FROM inventory_items WHERE id = ? AND store_id = ?', id, user.store_id)
    if (!before) throw notFound()
    db.update('inventory_items', id, {
      ...(body.name !== undefined && { name: body.name }),
      ...(body.unit !== undefined && { unit: body.unit }),
      ...(body.minQty !== undefined && { min_qty: body.minQty }),
      ...(body.unitCostCents !== undefined && { unit_cost_cents: body.unitCostCents }),
      ...(body.supplier !== undefined && { supplier: body.supplier }),
      ...(body.perishable !== undefined && { perishable: body.perishable }),
      ...(body.active !== undefined && { active: body.active }),
      updated_at: nowIso(),
    })
    audit(actor, 'inventory.update', 'inventory_item', id, before, body)
    return { ok: true }
  })

  app.post('/v1/admin/inventory/:id/movements', async (req) => {
    const { actor, user } = requireStaff(req, 'inventory.manage')
    const id = Number((req.params as { id: string }).id)
    const body = parse(
      z.object({
        type: z.enum(['IN', 'LOSS', 'ADJUST', 'INVENTORY']),
        quantity: z.number().min(-1_000_000).max(1_000_000),
        reason: zRequired(200, 'Motivo'),
        unitCostCents: z.number().int().min(0).nullish(),
      }),
      req.body,
    )
    const store = getStore(user.store_id)
    const balance = tx(() => manualMovement(actor, id, body.type, body.quantity, body.reason, body.unitCostCents, !!store.allow_negative_stock))
    return { balance }
  })

  app.get('/v1/admin/inventory/movements', async (req) => {
    const { user } = requireStaff(req, 'inventory.manage')
    const q = parse(z.object({ itemId: z.coerce.number().int().optional() }), req.query)
    return db.all(
      `SELECT m.id, m.type, m.quantity, m.balance_after balanceAfter, m.reason, m.order_id orderId, m.created_at createdAt,
              i.name itemName, i.unit, u.name userName, o.public_number orderNumber
       FROM stock_movements m JOIN inventory_items i ON i.id = m.inventory_item_id
       LEFT JOIN users u ON u.id = m.user_id LEFT JOIN orders o ON o.id = m.order_id
       WHERE m.store_id = ? ${q.itemId ? 'AND m.inventory_item_id = ?' : ''} ORDER BY m.id DESC LIMIT 200`,
      user.store_id,
      ...(q.itemId ? [q.itemId] : []),
    )
  })

  // ================= Cupons =================
  app.get('/v1/admin/coupons', async (req) => {
    const { user } = requireStaff(req, 'coupons.manage')
    return db
      .all<Record<string, unknown>>(
        `SELECT c.*, (SELECT COUNT(*) FROM coupon_redemptions r WHERE r.coupon_id = c.id AND r.status = 'CONFIRMED') used,
                (SELECT COUNT(*) FROM coupon_redemptions r WHERE r.coupon_id = c.id AND r.status = 'RESERVED') reserved,
                (SELECT COALESCE(SUM(discount_cents),0) FROM coupon_redemptions r WHERE r.coupon_id = c.id AND r.status = 'CONFIRMED') discountTotal
         FROM coupons c WHERE c.store_id = ? ORDER BY c.active DESC, c.id DESC`,
        user.store_id,
      )
      .map((c) => ({
        id: c.id,
        code: c.code,
        description: c.description,
        type: c.type,
        value: c.value,
        maxDiscountCents: c.max_discount_cents,
        minOrderCents: c.min_order_cents,
        maxUses: c.max_uses,
        maxUsesPerCustomer: c.max_uses_per_customer,
        firstOrderOnly: !!c.first_order_only,
        categoryIds: parseJson<number[]>(c.category_ids, []),
        startsAt: c.starts_at,
        endsAt: c.ends_at,
        active: !!c.active,
        used: c.used,
        reserved: c.reserved,
        discountTotal: c.discountTotal,
      }))
  })

  const couponValues = (b: z.infer<typeof couponSchema>) => {
    if (b.type === 'PERCENT' && (b.value < 1 || b.value > 100)) throw badRequest('INVALID_VALUE', 'Percentual deve estar entre 1 e 100.')
    if (b.type === 'FIXED' && b.value < 1) throw badRequest('INVALID_VALUE', 'Informe o valor do desconto.')
    return {
      code: b.code,
      description: b.description ?? null,
      type: b.type,
      value: b.type === 'FREE_DELIVERY' ? 0 : b.value,
      max_discount_cents: b.maxDiscountCents ?? null,
      min_order_cents: b.minOrderCents,
      max_uses: b.maxUses ?? null,
      max_uses_per_customer: b.maxUsesPerCustomer ?? null,
      first_order_only: b.firstOrderOnly,
      category_ids: b.categoryIds,
      starts_at: emptyToNull(b.startsAt),
      ends_at: emptyToNull(b.endsAt),
      active: b.active,
      updated_at: nowIso(),
    }
  }

  app.post('/v1/admin/coupons', async (req) => {
    const { actor, user } = requireStaff(req, 'coupons.manage')
    const body = parse(couponSchema, req.body)
    if (db.get('SELECT 1 FROM coupons WHERE store_id = ? AND code = ?', user.store_id, body.code)) throw conflict('DUPLICATE_CODE', 'Já existe um cupom com este código.')
    const id = db.insert('coupons', { store_id: user.store_id, ...couponValues(body), created_at: nowIso() })
    audit(actor, 'coupon.create', 'coupon', id, undefined, body)
    return { id }
  })

  app.put('/v1/admin/coupons/:id', async (req) => {
    const { actor, user } = requireStaff(req, 'coupons.manage')
    const id = Number((req.params as { id: string }).id)
    const body = parse(couponSchema, req.body)
    const before = db.get('SELECT * FROM coupons WHERE id = ? AND store_id = ?', id, user.store_id)
    if (!before) throw notFound()
    if (db.get('SELECT 1 FROM coupons WHERE store_id = ? AND code = ? AND id != ?', user.store_id, body.code, id)) throw conflict('DUPLICATE_CODE', 'Já existe um cupom com este código.')
    db.update('coupons', id, couponValues(body))
    audit(actor, 'coupon.update', 'coupon', id, before, body)
    return { ok: true }
  })

  // ================= Áreas de entrega =================
  app.get('/v1/admin/zones', async (req) => {
    const { user } = requireStaff(req, 'settings.manage')
    return db.all<Record<string, unknown>>('SELECT * FROM delivery_zones WHERE store_id = ? ORDER BY position, id', user.store_id).map((z) => ({
      id: z.id,
      name: z.name,
      kind: z.kind,
      districts: parseJson<string[]>(z.districts, []),
      zipStart: z.zip_start,
      zipEnd: z.zip_end,
      feeCents: z.fee_cents,
      freeAboveCents: z.free_above_cents,
      minOrderCents: z.min_order_cents,
      extraMinutes: z.extra_minutes,
      active: !!z.active,
      position: z.position,
    }))
  })

  const zoneValues = (b: z.infer<typeof zoneSchema>) => {
    if (b.kind === 'DISTRICT' && !b.districts.length) throw badRequest('DISTRICTS_REQUIRED', 'Informe ao menos um bairro.')
    if (b.kind === 'ZIP_RANGE' && (!b.zipStart || !b.zipEnd)) throw badRequest('ZIP_REQUIRED', 'Informe a faixa de CEP.')
    return {
      name: b.name,
      kind: b.kind,
      districts: b.districts,
      zip_start: b.zipStart || null,
      zip_end: b.zipEnd || null,
      fee_cents: b.feeCents,
      free_above_cents: b.freeAboveCents ?? null,
      min_order_cents: b.minOrderCents,
      extra_minutes: b.extraMinutes,
      active: b.active,
      position: b.position,
    }
  }

  app.post('/v1/admin/zones', async (req) => {
    const { actor, user } = requireStaff(req, 'settings.manage')
    const body = parse(zoneSchema, req.body)
    const id = db.insert('delivery_zones', { store_id: user.store_id, ...zoneValues(body) })
    audit(actor, 'zone.create', 'delivery_zone', id, undefined, body)
    return { id }
  })

  app.put('/v1/admin/zones/:id', async (req) => {
    const { actor, user } = requireStaff(req, 'settings.manage')
    const id = Number((req.params as { id: string }).id)
    const body = parse(zoneSchema, req.body)
    const before = db.get('SELECT * FROM delivery_zones WHERE id = ? AND store_id = ?', id, user.store_id)
    if (!before) throw notFound()
    db.update('delivery_zones', id, zoneValues(body))
    audit(actor, 'zone.update', 'delivery_zone', id, before, body)
    return { ok: true }
  })

  app.delete('/v1/admin/zones/:id', async (req) => {
    const { actor, user } = requireStaff(req, 'settings.manage')
    const id = Number((req.params as { id: string }).id)
    db.run('DELETE FROM delivery_zones WHERE id = ? AND store_id = ?', id, user.store_id)
    audit(actor, 'zone.delete', 'delivery_zone', id)
    return { ok: true }
  })

  // ================= Configurações da loja =================
  app.get('/v1/admin/settings', async (req) => {
    const { user } = requireStaff(req, 'settings.manage')
    const s = getStore(user.store_id)
    return {
      name: s.name,
      tagline: s.tagline,
      timezone: s.timezone,
      phone: s.phone,
      whatsapp: s.whatsapp,
      email: s.email,
      address: s.address,
      logoUrl: s.logo_url,
      heroImageUrl: s.hero_image_url,
      basePrepMinutes: s.base_prep_minutes,
      baseDeliveryMinutes: s.base_delivery_minutes,
      extraMinutes: s.extra_minutes,
      minOrderCents: s.min_order_cents,
      capacityPerSlot: s.capacity_per_slot,
      slotMinutes: s.slot_minutes,
      deliveryEnabled: !!s.delivery_enabled,
      pickupEnabled: !!s.pickup_enabled,
      paymentMethods: paymentMethods(s),
      autoAccept: !!s.auto_accept,
      kitchenCanAccept: !!s.kitchen_can_accept,
      allowNegativeStock: !!s.allow_negative_stock,
      hideOutOfStock: !!s.hide_out_of_stock,
      customerCancelMinutes: s.customer_cancel_minutes,
      cancellationPolicy: s.cancellation_policy,
      privacyTextVersion: s.privacy_text_version,
      hours: getHours(s.id),
      exceptions: getExceptions(s.id),
    }
  })

  app.patch('/v1/admin/settings', async (req) => {
    const { actor, user } = requireStaff(req, 'settings.manage')
    const body = parse(
      z.object({
        name: zRequired(80, 'Nome').optional(),
        tagline: zText(160).nullish(),
        timezone: zRequired(60, 'Fuso').optional(),
        phone: zText(30).nullish(),
        whatsapp: zText(30).nullish(),
        email: zText(120).nullish(),
        address: zText(200).nullish(),
        basePrepMinutes: z.number().int().min(1).max(240).optional(),
        baseDeliveryMinutes: z.number().int().min(0).max(240).optional(),
        extraMinutes: z.number().int().min(0).max(240).optional(),
        minOrderCents: zCents.optional(),
        capacityPerSlot: z.number().int().min(0).max(1000).optional(),
        slotMinutes: z.number().int().min(5).max(240).optional(),
        deliveryEnabled: z.boolean().optional(),
        pickupEnabled: z.boolean().optional(),
        paymentMethods: z.array(z.enum(PAYMENT_METHODS)).min(1, 'Ative ao menos uma forma de pagamento.').optional(),
        autoAccept: z.boolean().optional(),
        kitchenCanAccept: z.boolean().optional(),
        allowNegativeStock: z.boolean().optional(),
        hideOutOfStock: z.boolean().optional(),
        customerCancelMinutes: z.number().int().min(0).max(120).optional(),
        cancellationPolicy: zText(1000).nullish(),
        privacyTextVersion: zText(20).optional(),
      }),
      req.body,
    )
    if (body.timezone) {
      try {
        new Intl.DateTimeFormat('pt-BR', { timeZone: body.timezone })
      } catch {
        throw badRequest('INVALID_TIMEZONE', 'Fuso horário inválido.')
      }
    }
    const map: Record<string, string> = {
      name: 'name', tagline: 'tagline', timezone: 'timezone', phone: 'phone', whatsapp: 'whatsapp', email: 'email', address: 'address',
      basePrepMinutes: 'base_prep_minutes', baseDeliveryMinutes: 'base_delivery_minutes',
      extraMinutes: 'extra_minutes', minOrderCents: 'min_order_cents', capacityPerSlot: 'capacity_per_slot', slotMinutes: 'slot_minutes',
      deliveryEnabled: 'delivery_enabled', pickupEnabled: 'pickup_enabled', paymentMethods: 'payment_methods', autoAccept: 'auto_accept',
      kitchenCanAccept: 'kitchen_can_accept', allowNegativeStock: 'allow_negative_stock', hideOutOfStock: 'hide_out_of_stock',
      customerCancelMinutes: 'customer_cancel_minutes', cancellationPolicy: 'cancellation_policy', privacyTextVersion: 'privacy_text_version',
    }
    const changes: Record<string, unknown> = { updated_at: nowIso() }
    for (const [k, v] of Object.entries(body)) if (v !== undefined && map[k]) changes[map[k]] = v
    const before = getStore(user.store_id)
    db.update('stores', user.store_id, changes)
    audit(actor, 'settings.update', 'store', user.store_id, before, changes)
    return { ok: true }
  })

  // Logo e capa guardados no banco de dados (tabela media).
  const imageKind = z.object({ kind: z.enum(['logo', 'hero']) })
  app.post('/v1/admin/settings/images/:kind', { bodyLimit: 5 * 1024 * 1024 }, async (req) => {
    const { actor } = requireStaff(req, 'settings.manage')
    const { kind } = parse(imageKind, req.params)
    const body = parse(z.object({ dataUrl: z.string().min(30).max(5 * 1024 * 1024) }), req.body)
    return { url: saveStoreImage(actor, kind, body.dataUrl) }
  })

  app.delete('/v1/admin/settings/images/:kind', async (req) => {
    const { actor } = requireStaff(req, 'settings.manage')
    const { kind } = parse(imageKind, req.params)
    removeStoreImage(actor, kind)
    return { ok: true }
  })

  app.put('/v1/admin/settings/hours', async (req) => {
    const { actor, user } = requireStaff(req, 'settings.manage')
    const body = parse(z.object({ hours: z.array(z.object({ weekday: z.number().int().min(0).max(6), opens: zTime, closes: zTime })).max(30) }), req.body)
    for (const h of body.hours) if (h.opens === h.closes) throw badRequest('INVALID_HOURS', 'Abertura e fechamento não podem ser iguais.')
    tx(() => {
      const before = getHours(user.store_id)
      db.run('DELETE FROM business_hours WHERE store_id = ?', user.store_id)
      for (const h of body.hours) db.insert('business_hours', { store_id: user.store_id, ...h })
      audit(actor, 'settings.hours', 'store', user.store_id, before, body.hours)
    })
    return { ok: true }
  })

  app.post('/v1/admin/settings/exceptions', async (req) => {
    const { actor, user } = requireStaff(req, 'settings.manage')
    const body = parse(z.object({ date: zDate, closed: z.boolean(), opens: zTime.nullish(), closes: zTime.nullish(), note: zText(120).nullish() }), req.body)
    if (!body.closed && (!body.opens || !body.closes)) throw badRequest('INVALID_HOURS', 'Informe o horário especial.')
    db.run('DELETE FROM hour_exceptions WHERE store_id = ? AND date = ?', user.store_id, body.date)
    const id = db.insert('hour_exceptions', { store_id: user.store_id, date: body.date, closed: body.closed, opens: body.opens ?? null, closes: body.closes ?? null, note: body.note ?? null })
    audit(actor, 'settings.exception', 'store', user.store_id, undefined, body)
    return { id }
  })

  app.delete('/v1/admin/settings/exceptions/:id', async (req) => {
    const { actor, user } = requireStaff(req, 'settings.manage')
    const id = Number((req.params as { id: string }).id)
    db.run('DELETE FROM hour_exceptions WHERE id = ? AND store_id = ?', id, user.store_id)
    audit(actor, 'settings.exception_delete', 'store', user.store_id, { id })
    return { ok: true }
  })

  // ================= Usuários =================
  app.get('/v1/admin/users', async (req) => {
    const { user } = requireStaff(req, 'users.manage')
    return db.all('SELECT id, name, email, phone, role, active, last_login_at lastLoginAt, created_at createdAt FROM users WHERE store_id = ? ORDER BY active DESC, name', user.store_id)
  })

  app.post('/v1/admin/users', async (req) => {
    const { actor, user } = requireStaff(req, 'users.manage')
    const body = parse(z.object({ name: zRequired(80, 'Nome'), email: z.string().trim().toLowerCase().email('E-mail inválido.'), phone: zText(30).nullish(), role: z.enum(ROLES), password: z.string().min(8, 'A senha deve ter ao menos 8 caracteres.').max(200) }), req.body)
    if (db.get('SELECT 1 FROM users WHERE store_id = ? AND email = ?', user.store_id, body.email)) throw conflict('DUPLICATE_EMAIL', 'Já existe um usuário com este e-mail.')
    const id = db.insert('users', { store_id: user.store_id, name: body.name, email: body.email, phone: body.phone ?? null, role: body.role, password_hash: hashPassword(body.password), active: 1, created_at: nowIso(), updated_at: nowIso() })
    audit(actor, 'user.create', 'user', id, undefined, { ...body, password: undefined })
    return { id }
  })

  app.patch('/v1/admin/users/:id', async (req) => {
    const { actor, user } = requireStaff(req, 'users.manage')
    const id = Number((req.params as { id: string }).id)
    const body = parse(z.object({ name: zRequired(80, 'Nome').optional(), phone: zText(30).nullish(), role: z.enum(ROLES).optional(), active: z.boolean().optional(), password: z.string().min(8, 'A senha deve ter ao menos 8 caracteres.').max(200).optional() }), req.body)
    const before = db.get<{ id: number; role: string; active: number }>('SELECT id, name, role, active FROM users WHERE id = ? AND store_id = ?', id, user.store_id)
    if (!before) throw notFound()
    if (id === user.id && (body.active === false || (body.role && body.role !== 'ADMIN'))) throw businessRule('SELF_LOCKOUT', 'Você não pode desativar ou rebaixar a própria conta.')
    const changes: Record<string, unknown> = { updated_at: nowIso() }
    if (body.name) changes.name = body.name
    if (body.phone !== undefined) changes.phone = body.phone
    if (body.role) changes.role = body.role
    if (body.active !== undefined) changes.active = body.active
    if (body.password) changes.password_hash = hashPassword(body.password)
    db.update('users', id, changes)
    // Desativação ou troca de senha revoga sessões imediatamente (RF-003, RF-005).
    if (body.active === false || body.password || body.role) revokeAllUserSessions(id)
    audit(actor, 'user.update', 'user', id, before, { ...body, password: body.password ? '[alterada]' : undefined })
    return { ok: true }
  })

  // ================= Clientes =================
  app.get('/v1/admin/customers', async (req) => {
    const { user } = requireStaff(req, 'customers.view')
    const q = parse(z.object({ search: zText(60).optional() }), req.query)
    const digits = q.search?.replace(/\D/g, '') ?? ''
    const search = q.search ? `AND (c.name LIKE ? ${digits.length >= 4 ? 'OR c.phone LIKE ?' : ''})` : ''
    const params: unknown[] = [user.store_id]
    if (q.search) {
      params.push(`%${q.search}%`)
      if (digits.length >= 4) params.push(`%${digits}%`)
    }
    const rows = db.all<Record<string, unknown>>(
      `SELECT c.id, c.name, c.phone, c.email, c.marketing_consent, c.anonymized_at, c.created_at,
              COUNT(o.id) orders, COALESCE(SUM(CASE WHEN o.status = 'COMPLETED' THEN o.total_cents END), 0) spent, MAX(o.created_at) lastOrderAt
       FROM customers c LEFT JOIN orders o ON o.customer_id = c.id
       WHERE c.store_id = ? ${search} GROUP BY c.id ORDER BY lastOrderAt DESC NULLS LAST, c.id DESC LIMIT 100`,
      ...params,
    )
    // Minimização (§11.1): atendente vê telefone mascarado na listagem.
    const mask = user.role === 'ATTENDANT'
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      phone: mask && typeof r.phone === 'string' ? `${r.phone.slice(0, 5)}*****${r.phone.slice(-2)}` : r.phone,
      email: mask ? null : r.email,
      marketingConsent: !!r.marketing_consent,
      anonymized: !!r.anonymized_at,
      orders: r.orders,
      spentCents: r.spent,
      lastOrderAt: r.lastOrderAt,
      createdAt: r.created_at,
    }))
  })

  app.get('/v1/admin/customers/:id', async (req) => {
    const { actor, user } = requireStaff(req, 'customers.view')
    const id = Number((req.params as { id: string }).id)
    const c = db.get<Record<string, unknown>>('SELECT * FROM customers WHERE id = ? AND store_id = ?', id, user.store_id)
    if (!c) throw notFound()
    audit(actor, 'customer.view', 'customer', id)
    return {
      id: c.id,
      name: c.name,
      phone: c.phone,
      email: c.email,
      notes: c.notes,
      marketingConsent: !!c.marketing_consent,
      anonymized: !!c.anonymized_at,
      createdAt: c.created_at,
      addresses: db.all('SELECT id, label, street, number, complement, district, city, state, zip, reference FROM addresses WHERE customer_id = ? AND active = 1', id),
      consents: db.all('SELECT type, granted, text_version textVersion, source, created_at createdAt FROM consents WHERE customer_id = ? ORDER BY id DESC', id),
      orders: db.all('SELECT id, public_number publicNumber, status, total_cents totalCents, created_at createdAt FROM orders WHERE customer_id = ? ORDER BY created_at DESC LIMIT 50', id),
    }
  })

  app.patch('/v1/admin/customers/:id', async (req) => {
    const { actor, user } = requireStaff(req, 'customers.view')
    const id = Number((req.params as { id: string }).id)
    const body = parse(z.object({ notes: zText(1000).nullish() }), req.body)
    const before = db.get('SELECT notes FROM customers WHERE id = ? AND store_id = ?', id, user.store_id)
    if (!before) throw notFound()
    db.update('customers', id, { notes: body.notes ?? null, updated_at: nowIso() })
    audit(actor, 'customer.notes', 'customer', id, before, body)
    return { ok: true }
  })

  app.post('/v1/admin/customers/:id/anonymize', async (req) => {
    const { actor, user } = requireStaff(req, 'customers.manage')
    const id = Number((req.params as { id: string }).id)
    if (!db.get('SELECT 1 FROM customers WHERE id = ? AND store_id = ?', id, user.store_id)) throw notFound()
    const active = db.get(`SELECT 1 FROM orders WHERE customer_id = ? AND status NOT IN ('COMPLETED','CANCELLED','REFUSED','FAILED')`, id)
    if (active) throw businessRule('ACTIVE_ORDERS', 'O cliente possui pedidos em andamento.')
    anonymizeCustomer(id, actor)
    return { ok: true }
  })

  // ================= Caixa =================
  app.get('/v1/admin/cash', async (req) => {
    const { user } = requireStaff(req, 'cash.manage')
    const current = currentSession(user.store_id)
    return {
      current: current ? sessionSummary(current) : null,
      history: listSessions(user.store_id).filter((s) => s.closed_at).map(sessionSummary),
    }
  })
  app.post('/v1/admin/cash/open', async (req) => {
    const { actor } = requireStaff(req, 'cash.manage')
    const body = parse(z.object({ openingCents: zCents }), req.body)
    return { id: openCash(actor, body.openingCents) }
  })
  app.post('/v1/admin/cash/movements', async (req) => {
    const { actor } = requireStaff(req, 'cash.manage')
    const body = parse(z.object({ type: z.enum(['SUPPLY', 'WITHDRAWAL']), amountCents: zCents, reason: zRequired(200, 'Motivo') }), req.body)
    addCashMovement(actor, body.type, body.amountCents, body.reason)
    return { ok: true }
  })
  app.post('/v1/admin/cash/close', async (req) => {
    const { actor } = requireStaff(req, 'cash.manage')
    const body = parse(z.object({ countedCents: zCents, note: zText(300).nullish() }), req.body)
    return { id: closeCash(actor, body.countedCents, body.note) }
  })

  // ================= Relatórios =================
  const periodSchema = z.object({ from: zDate, to: zDate })
  app.get('/v1/admin/reports/sales', async (req) => {
    const { user } = requireStaff(req, 'reports.view')
    const q = parse(periodSchema, req.query)
    if (q.from > q.to) throw badRequest('INVALID_PERIOD', 'Período inválido.')
    return salesReport(getStore(user.store_id), q.from, q.to)
  })
  app.get('/v1/admin/reports/orders.csv', async (req, reply) => {
    const { actor, user } = requireStaff(req, 'reports.view')
    const q = parse(periodSchema, req.query)
    audit(actor, 'report.export', 'report', 'orders.csv', undefined, q)
    reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="pedidos_${q.from}_${q.to}.csv"`)
    return ordersCsv(getStore(user.store_id), q.from, q.to)
  })
  app.get('/v1/admin/reports/today', async (req) => {
    const { user } = requireStaff(req, 'orders.view')
    const store = getStore(user.store_id)
    const today = localParts(new Date(), store.timezone).date
    const r = salesReport(store, today, today)
    const lowStock = db.get<{ n: number }>('SELECT COUNT(*) n FROM inventory_items WHERE store_id = ? AND active = 1 AND stock_qty <= min_qty', store.id)?.n ?? 0
    return { date: today, summary: r.summary, lowStock }
  })

  // ================= Auditoria =================
  app.get('/v1/admin/audit', async (req) => {
    const { user } = requireStaff(req, 'audit.view')
    const q = parse(z.object({ entity: zText(40).optional(), page: z.coerce.number().int().min(1).default(1) }), req.query)
    const where = q.entity ? 'AND entity = ?' : ''
    return db.all(
      `SELECT id, actor_type actorType, actor_name actorName, action, entity, entity_id entityId, before, after, ip, created_at createdAt
       FROM audit_logs WHERE store_id = ? ${where} ORDER BY id DESC LIMIT 100 OFFSET ?`,
      user.store_id,
      ...(q.entity ? [q.entity] : []),
      (q.page - 1) * 100,
    )
  })

  // ================= Integrações (outbox / n8n) =================
  app.get('/v1/admin/integrations', async (req) => {
    const { user } = requireStaff(req, 'integrations.manage')
    const stats = db.all<{ status: string; n: number }>('SELECT status, COUNT(*) n FROM outbox_events WHERE store_id = ? GROUP BY status', user.store_id)
    const events = db.all(
      `SELECT id, event_id eventId, type, aggregate_id aggregateId, status, attempts, last_error lastError, next_attempt_at nextAttemptAt, created_at createdAt, sent_at sentAt
       FROM outbox_events WHERE store_id = ? ORDER BY id DESC LIMIT 100`,
      user.store_id,
    )
    const webhooks = db.all('SELECT provider, event_id eventId, type, result, received_at receivedAt FROM webhook_events ORDER BY id DESC LIMIT 30')
    return {
      n8nConfigured: !!config.n8nWebhookUrl,
      whatsappConfigured: !!process.env.WHATSAPP_APP_SECRET,
      paymentProvider: process.env.PAYMENT_PROVIDER ?? 'mock',
      stats: Object.fromEntries(stats.map((s) => [s.status, s.n])),
      events,
      webhooks,
    }
  })
  app.post('/v1/admin/integrations/outbox/:id/retry', async (req) => {
    const { actor } = requireStaff(req, 'integrations.manage')
    const id = Number((req.params as { id: string }).id)
    const changed = retryEvent(id)
    audit(actor, 'outbox.retry', 'outbox_event', id)
    void processOutbox()
    return { ok: changed > 0 }
  })
}
