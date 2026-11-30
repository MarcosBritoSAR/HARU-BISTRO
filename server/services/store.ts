import type { PaymentMethod } from '../../shared/domain.ts'
import { db, parseJson } from '../db.ts'
import { notFound } from '../lib/errors.ts'
import { addDaysToLocalDate, localParts, timeToMinutes, zonedToUtc } from '../lib/time.ts'

export type StoreRow = {
  id: number
  name: string
  slug: string
  tagline: string | null
  timezone: string
  currency: string
  phone: string | null
  whatsapp: string | null
  email: string | null
  address: string | null
  logo_url: string | null
  hero_image_url: string | null
  base_prep_minutes: number
  base_delivery_minutes: number
  extra_minutes: number
  min_order_cents: number
  capacity_per_slot: number
  slot_minutes: number
  paused: number
  pause_reason: string | null
  delivery_enabled: number
  pickup_enabled: number
  payment_methods: string
  auto_accept: number
  kitchen_can_accept: number
  allow_negative_stock: number
  hide_out_of_stock: number
  customer_cancel_minutes: number
  cancellation_policy: string | null
  privacy_text_version: string
}

export type HourRow = { id: number; weekday: number; opens: string; closes: string }
export type ExceptionRow = { id: number; date: string; closed: number; opens: string | null; closes: string | null; note: string | null }

export function getStore(storeId = 1) {
  const store = db.get<StoreRow>('SELECT * FROM stores WHERE id = ?', storeId)
  if (!store) throw notFound('Loja não encontrada.')
  return store
}

export function getDefaultStoreId() {
  return db.get<{ id: number }>('SELECT id FROM stores ORDER BY id LIMIT 1')?.id ?? 1
}

export function paymentMethods(store: StoreRow) {
  return parseJson<PaymentMethod[]>(store.payment_methods, [])
}

export function getHours(storeId: number) {
  return db.all<HourRow>('SELECT id, weekday, opens, closes FROM business_hours WHERE store_id = ? ORDER BY weekday, opens', storeId)
}

export function getExceptions(storeId: number) {
  return db.all<ExceptionRow>(
    'SELECT id, date, closed, opens, closes, note FROM hour_exceptions WHERE store_id = ? ORDER BY date',
    storeId,
  )
}

type Window = { opens: string; closes: string }

function windowsForDate(storeId: number, localDate: string, weekday: number): Window[] {
  const exception = db.get<ExceptionRow>('SELECT * FROM hour_exceptions WHERE store_id = ? AND date = ?', storeId, localDate)
  if (exception) {
    if (exception.closed || !exception.opens || !exception.closes) return []
    return [{ opens: exception.opens, closes: exception.closes }]
  }
  return db
    .all<HourRow>('SELECT opens, closes FROM business_hours WHERE store_id = ? AND weekday = ? ORDER BY opens', storeId, weekday)
    .map((h) => ({ opens: h.opens, closes: h.closes }))
}

export type OpenStatus = {
  open: boolean
  accepting: boolean
  reason: string | null
  closesAt: string | null
  nextOpenAt: string | null
}

/** Calcula se a loja está aberta agora, considerando horário semanal, exceções, janelas que viram a noite e pausa manual. */
export function storeOpenStatus(store: StoreRow, at = new Date()): OpenStatus {
  const local = localParts(at, store.timezone)
  const today = windowsForDate(store.id, local.date, local.weekday)
  const yesterdayDate = addDaysToLocalDate(local.date, -1)
  const yesterday = windowsForDate(store.id, yesterdayDate, (local.weekday + 6) % 7)

  let closesAt: Date | null = null
  for (const w of today) {
    const o = timeToMinutes(w.opens)
    const c = timeToMinutes(w.closes)
    const overnight = c <= o
    if (local.minutes >= o && (overnight || local.minutes < c)) {
      closesAt = overnight
        ? zonedToUtc(addDaysToLocalDate(local.date, 1), w.closes, store.timezone)
        : zonedToUtc(local.date, w.closes, store.timezone)
    }
  }
  for (const w of yesterday) {
    const o = timeToMinutes(w.opens)
    const c = timeToMinutes(w.closes)
    if (c <= o && local.minutes < c) closesAt = zonedToUtc(local.date, w.closes, store.timezone)
  }

  const open = closesAt !== null
  const nextOpenAt = open ? null : findNextOpening(store, at)
  let reason: string | null = null
  if (!open) reason = 'Loja fechada no momento.'
  else if (store.paused) reason = store.pause_reason || 'Pausamos temporariamente o recebimento de novos pedidos.'
  return {
    open,
    accepting: open && !store.paused,
    reason,
    closesAt: closesAt?.toISOString() ?? null,
    nextOpenAt,
  }
}

function findNextOpening(store: StoreRow, at: Date) {
  const local = localParts(at, store.timezone)
  for (let i = 0; i <= 14; i++) {
    const date = addDaysToLocalDate(local.date, i)
    const weekday = (local.weekday + i) % 7
    for (const w of windowsForDate(store.id, date, weekday)) {
      const start = zonedToUtc(date, w.opens, store.timezone)
      if (start.getTime() > at.getTime()) return start.toISOString()
    }
  }
  return null
}

/** Pedidos ativos na janela de capacidade atual (RF-058). */
export function activeOrdersInSlot(store: StoreRow, at = new Date()) {
  const since = new Date(at.getTime() - store.slot_minutes * 60_000).toISOString()
  return (
    db.get<{ n: number }>(
      `SELECT COUNT(*) n FROM orders WHERE store_id = ? AND created_at >= ?
       AND status NOT IN ('CANCELLED','REFUSED','FAILED','DRAFT')`,
      store.id,
      since,
    )?.n ?? 0
  )
}

/** Fila de produção atual: usada para ajustar a promessa de entrega. */
export function productionQueueSize(storeId: number) {
  return (
    db.get<{ n: number }>(
      `SELECT COUNT(*) n FROM orders WHERE store_id = ? AND status IN ('PENDING_ACCEPTANCE','CONFIRMED','IN_PREPARATION')`,
      storeId,
    )?.n ?? 0
  )
}

export function publicStore(store: StoreRow) {
  const status = storeOpenStatus(store)
  const queue = productionQueueSize(store.id)
  const queueExtra = Math.floor(queue / 4) * 5
  const prep = store.base_prep_minutes + store.extra_minutes + queueExtra
  return {
    name: store.name,
    slug: store.slug,
    tagline: store.tagline,
    phone: store.phone,
    whatsapp: store.whatsapp,
    address: store.address,
    logoUrl: store.logo_url,
    heroImageUrl: store.hero_image_url,
    timezone: store.timezone,
    minOrderCents: store.min_order_cents,
    deliveryEnabled: !!store.delivery_enabled,
    pickupEnabled: !!store.pickup_enabled,
    paymentMethods: paymentMethods(store),
    cancellationPolicy: store.cancellation_policy,
    privacyTextVersion: store.privacy_text_version,
    estimate: {
      deliveryMin: prep + store.base_delivery_minutes,
      deliveryMax: prep + store.base_delivery_minutes + 10,
      pickupMin: prep,
      pickupMax: prep + 10,
    },
    status,
    hours: getHours(store.id).map((h) => ({ weekday: h.weekday, opens: h.opens, closes: h.closes })),
  }
}
