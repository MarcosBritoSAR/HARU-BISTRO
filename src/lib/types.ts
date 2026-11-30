import type { Fulfillment, OrderStatus, PaymentMethod, Permission, Role } from '../../shared/domain'

export type StoreStatus = { open: boolean; accepting: boolean; reason: string | null; closesAt: string | null; nextOpenAt: string | null }

export type Storefront = {
  name: string
  tagline: string | null
  phone: string | null
  whatsapp: string | null
  address: string | null
  logoUrl: string | null
  heroImageUrl: string | null
  timezone: string
  minOrderCents: number
  deliveryEnabled: boolean
  pickupEnabled: boolean
  paymentMethods: PaymentMethod[]
  cancellationPolicy: string | null
  privacyTextVersion: string
  estimate: { deliveryMin: number; deliveryMax: number; pickupMin: number; pickupMax: number }
  status: StoreStatus
  hours: { weekday: number; opens: string; closes: string }[]
}

export type CatalogOption = { id: number; name: string; priceCents: number }
export type CatalogGroup = { id: number; name: string; min: number; max: number; options: CatalogOption[] }
export type CatalogProduct = {
  id: number
  categoryId: number
  name: string
  description: string | null
  imageUrl: string | null
  priceCents: number
  originalPriceCents: number | null
  tags: string[]
  allergens: string[]
  featured: boolean
  serves: number | null
  pieces: number | null
  available: boolean
  unavailableReason: string | null
  stockLeft: number | null
  optionGroups: CatalogGroup[]
}
export type Catalog = { categories: { id: number; name: string; slug: string }[]; products: CatalogProduct[] }

export type Address = {
  id?: number
  label?: string | null
  street: string
  number: string
  complement?: string | null
  district: string
  city: string
  state: string
  zip: string
  reference?: string | null
}

export type QuoteIssue = { code: string; message: string; field?: string; productId?: number; lineIndex?: number }
export type Quote = {
  ok: boolean
  issues: QuoteIssue[]
  lines: { productId: number; name: string; quantity: number; unitPriceCents: number; optionsPriceCents: number; totalCents: number }[]
  zone: { id: number; name: string } | null
  coupon: { id: number; code: string; message: string | null } | null
  totals: { subtotal: number; discount: number; deliveryFee: number; total: number }
  estimate: { min: number; max: number }
  storeStatus: StoreStatus
}

export type OrderItem = {
  id: number
  productId: number | null
  name: string
  quantity: number
  unitPriceCents: number
  optionsPriceCents: number
  totalCents: number
  options: { groupName: string; optionId: number; name: string; priceCents: number }[]
  allergens: string[]
  notes: string | null
  ready: boolean
}

export type OrderDetail = {
  id: string
  publicNumber: string
  trackingToken: string
  status: OrderStatus
  statusLabel: string
  origin: string
  fulfillment: Fulfillment
  paymentMethod: PaymentMethod
  paymentStatus: string
  customer: { id: number | null; name: string; phone: string }
  address: Address | null
  zoneName: string | null
  notes: string | null
  changeForCents: number | null
  couponCode: string | null
  totals: { subtotal: number; discount: number; deliveryFee: number; total: number }
  estimate: { min: number | null; max: number | null; promisedAt: string | null }
  courierName: string | null
  cancelReason: string | null
  problemReason: string | null
  cancellableByCustomer: boolean
  items: OrderItem[]
  timeline: { type: string; from: string | null; to: string | null; actor: string | null; reason: string | null; at: string }[]
  payment: {
    id: string
    method: PaymentMethod
    status: string
    amountCents: number
    pixCode: string | null
    pixQr?: string | null
    expiresAt: string | null
    paidAt: string | null
    provider: string
  } | null
  printCount?: number
  costCents?: number | null
  deliveryAttempts?: number
  deliveryEvidence?: string | null
  version?: number
  createdAt: string
  confirmedAt: string | null
  readyAt: string | null
  dispatchedAt: string | null
  completedAt: string | null
  cancelledAt: string | null
  store?: { name: string; phone: string | null; whatsapp: string | null; address: string | null }
  simulatePayments?: boolean
}

export type OrderCard = {
  id: string
  publicNumber: string
  status: OrderStatus
  fulfillment: Fulfillment
  origin: string
  paymentMethod: PaymentMethod
  paymentStatus: string
  customerName: string
  totalCents: number
  changeForCents: number | null
  notes: string | null
  district: string | null
  addressLine: string | null
  courierName: string | null
  problemReason: string | null
  printCount: number
  createdAt: string
  promisedAt: string | null
  updatedAt: string
  version: number
  items: { id: number; name: string; quantity: number; options: string[]; notes: string | null; ready: boolean; allergens: string[] }[]
}

export type Me = {
  user: { id: number; name: string; email: string; role: Role }
  permissions: Permission[]
  store: { name: string; paused: boolean; pauseReason: string | null; extraMinutes: number; status: StoreStatus; timezone: string }
}
