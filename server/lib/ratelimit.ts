import { tooMany } from './errors.ts'

// Rate limit em memória (janela deslizante simples). Para múltiplas instâncias, mover para Redis.
const buckets = new Map<string, number[]>()

export function rateLimit(key: string, limit: number, windowMs: number) {
  if (process.env.DISABLE_RATE_LIMIT === 'true') return
  const now = Date.now()
  const hits = (buckets.get(key) ?? []).filter((t) => now - t < windowMs)
  if (hits.length >= limit) throw tooMany()
  hits.push(now)
  buckets.set(key, hits)
}

setInterval(() => {
  const now = Date.now()
  for (const [key, hits] of buckets) {
    if (!hits.some((t) => now - t < 3_600_000)) buckets.delete(key)
  }
}, 600_000).unref()
