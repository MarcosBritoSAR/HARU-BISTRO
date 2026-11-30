import { useSyncExternalStore } from 'react'

// Carrinho no navegador. O servidor recalcula tudo na cotação e na criação do pedido (RF-020).
export type CartLine = {
  key: string
  productId: number
  name: string
  imageUrl: string | null
  unitPriceCents: number
  optionIds: number[]
  optionNames: string[]
  notes: string
  quantity: number
}

const STORAGE_KEY = 'haru.cart.v1'
const listeners = new Set<() => void>()

function load(): CartLine[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    return raw ? (JSON.parse(raw) as CartLine[]) : []
  } catch {
    return []
  }
}

let lines: CartLine[] = load()

function save(next: CartLine[]) {
  lines = next
  localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  listeners.forEach((l) => l())
}

window.addEventListener('storage', (e) => {
  if (e.key === STORAGE_KEY) {
    lines = load()
    listeners.forEach((l) => l())
  }
})

export const cart = {
  add(line: Omit<CartLine, 'key'>) {
    const key = `${line.productId}:${[...line.optionIds].sort().join(',')}:${line.notes.trim()}`
    const existing = lines.find((l) => l.key === key)
    if (existing) save(lines.map((l) => (l.key === key ? { ...l, quantity: Math.min(50, l.quantity + line.quantity) } : l)))
    else save([...lines, { ...line, key }])
  },
  setQuantity(key: string, quantity: number) {
    if (quantity <= 0) save(lines.filter((l) => l.key !== key))
    else save(lines.map((l) => (l.key === key ? { ...l, quantity: Math.min(50, quantity) } : l)))
  },
  remove(key: string) {
    save(lines.filter((l) => l.key !== key))
  },
  clear() {
    save([])
  },
  get lines() {
    return lines
  },
}

export function useCart() {
  const current = useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => lines,
  )
  const count = current.reduce((s, l) => s + l.quantity, 0)
  const subtotal = current.reduce((s, l) => s + l.unitPriceCents * l.quantity, 0)
  return { lines: current, count, subtotal }
}

export const toApiItems = (list: CartLine[]) =>
  list.map((l) => ({ productId: l.productId, quantity: l.quantity, optionIds: l.optionIds, notes: l.notes || undefined }))
