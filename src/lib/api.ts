export class ApiError extends Error {
  status: number
  code: string
  details?: { field?: string; issues?: { code?: string; message: string; path?: string }[] } & Record<string, unknown>
  requestId?: string
  constructor(status: number, code: string, message: string, details?: ApiError['details'], requestId?: string) {
    super(message)
    this.status = status
    this.code = code
    this.details = details
    this.requestId = requestId
  }
}

type Options = { method?: string; body?: unknown; signal?: AbortSignal }

/** Cliente HTTP com retry seguro para leituras e erros padronizados (§10.3). */
export async function api<T = unknown>(path: string, opts: Options = {}): Promise<T> {
  const method = opts.method ?? (opts.body !== undefined ? 'POST' : 'GET')
  const attempts = method === 'GET' ? 3 : 1
  let lastError: unknown
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(path, {
        method,
        credentials: 'same-origin',
        headers: opts.body !== undefined ? { 'content-type': 'application/json' } : undefined,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: opts.signal,
      })
      const text = await res.text()
      const data = text ? safeJson(text) : null
      if (!res.ok) {
        const err = (data as { error?: { code: string; message: string; details?: ApiError['details']; request_id?: string } })?.error
        throw new ApiError(res.status, err?.code ?? 'HTTP_ERROR', err?.message ?? `Erro ${res.status}`, err?.details, err?.request_id)
      }
      return data as T
    } catch (error) {
      lastError = error
      if (error instanceof ApiError || (error as Error).name === 'AbortError') throw error
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, 400 * (i + 1)))
    }
  }
  throw new ApiError(0, 'NETWORK_ERROR', 'Sem conexão com o servidor. Verifique sua internet e tente novamente.', { cause: String(lastError) })
}

function safeJson(text: string) {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

export const errorMessage = (error: unknown) =>
  error instanceof ApiError ? error.message : error instanceof Error ? error.message : 'Algo deu errado.'
