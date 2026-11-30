import { useEffect, useState } from 'react'
import { api } from '../lib/api'
import type { Catalog, Storefront } from '../lib/types'

// Cache simples em memória com revalidação periódica (horário/pausa podem mudar a qualquer momento).
let storeCache: Storefront | null = null
let catalogCache: Catalog | null = null
const subscribers = new Set<() => void>()
let inflight: Promise<void> | null = null

async function refresh() {
  if (inflight) return inflight
  inflight = (async () => {
    try {
      const [store, catalog] = await Promise.all([api<Storefront>('/v1/storefront'), api<Catalog>('/v1/catalog')])
      storeCache = store
      catalogCache = catalog
      subscribers.forEach((s) => s())
    } finally {
      inflight = null
    }
  })()
  return inflight
}

export function useStorefront() {
  const [, force] = useState(0)
  const [error, setError] = useState<unknown>(null)
  useEffect(() => {
    const sub = () => force((n) => n + 1)
    subscribers.add(sub)
    if (!storeCache) refresh().catch(setError)
    const timer = setInterval(() => refresh().catch(() => undefined), 60_000)
    return () => {
      subscribers.delete(sub)
      clearInterval(timer)
    }
  }, [])
  return {
    store: storeCache,
    catalog: catalogCache,
    error,
    reload: () => {
      setError(null)
      return refresh().catch(setError)
    },
  }
}

export const refreshStorefront = refresh
