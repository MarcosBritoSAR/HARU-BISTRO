import type { Role } from '../../shared/domain.ts'

/** Quem está executando a ação. Usado em auditoria, eventos e autorização. */
export type Actor = {
  type: 'USER' | 'CUSTOMER' | 'GUEST' | 'SYSTEM' | 'PROVIDER'
  id?: number
  name: string
  role?: Role
  storeId: number
  ip?: string
  userAgent?: string
  requestId?: string
}

export const systemActor = (storeId: number, name = 'Sistema'): Actor => ({ type: 'SYSTEM', name, storeId })
