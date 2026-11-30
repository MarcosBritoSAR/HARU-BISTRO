import type { Role } from '../../shared/domain.ts'
import { config } from '../config.ts'
import { db } from '../db.ts'
import { otpCode, randomToken, sha256, verifyPassword } from '../lib/crypto.ts'
import { AppError, unauthorized } from '../lib/errors.ts'
import { rateLimit } from '../lib/ratelimit.ts'
import { nowIso } from '../lib/time.ts'
import { audit } from './audit.ts'
import { enqueueEvent } from './outbox.ts'
import { normalizePhone } from './pricing.ts'
import { getStore } from './store.ts'

export type UserRow = {
  id: number
  store_id: number
  name: string
  email: string
  phone: string | null
  password_hash: string
  role: Role
  active: number
  last_login_at: string | null
}

export type CustomerRow = {
  id: number
  store_id: number
  name: string
  phone: string
  email: string | null
  birth_date: string | null
  marketing_consent: number
  notes: string | null
  anonymized_at: string | null
  created_at: string
}

type Meta = { ip?: string; userAgent?: string }

function createSession(kind: 'USER' | 'CUSTOMER', id: number, days: number, meta: Meta) {
  const token = randomToken(32)
  db.insert('sessions', {
    token_hash: sha256(token),
    kind,
    user_id: kind === 'USER' ? id : null,
    customer_id: kind === 'CUSTOMER' ? id : null,
    ip: meta.ip ?? null,
    user_agent: meta.userAgent?.slice(0, 300) ?? null,
    expires_at: new Date(Date.now() + days * 86_400_000).toISOString(),
    created_at: nowIso(),
  })
  return token
}

export function loginUser(storeId: number, email: string, password: string, meta: Meta) {
  rateLimit(`login:${meta.ip}`, 10, 60_000)
  rateLimit(`login:${email.toLowerCase()}`, 8, 5 * 60_000)
  const user = db.get<UserRow>('SELECT * FROM users WHERE store_id = ? AND email = ?', storeId, email.trim().toLowerCase())
  if (!user || !verifyPassword(password, user.password_hash)) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'E-mail ou senha inválidos.')
  }
  if (!user.active) throw new AppError(403, 'USER_DISABLED', 'Usuário desativado. Fale com o administrador.')
  db.update('users', user.id, { last_login_at: nowIso() })
  audit({ type: 'USER', id: user.id, name: user.name, role: user.role, storeId, ...meta }, 'auth.login', 'user', user.id)
  return { token: createSession('USER', user.id, config.sessionDays, meta), user }
}

export function revokeSession(token: string) {
  db.run('UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL', nowIso(), sha256(token))
}

export function revokeAllUserSessions(userId: number) {
  db.run('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL', nowIso(), userId)
}

type SessionRow = { kind: 'USER' | 'CUSTOMER'; user_id: number | null; customer_id: number | null; expires_at: string; revoked_at: string | null }

function findSession(token: string | undefined) {
  if (!token) return null
  const s = db.get<SessionRow>('SELECT kind, user_id, customer_id, expires_at, revoked_at FROM sessions WHERE token_hash = ?', sha256(token))
  if (!s || s.revoked_at || s.expires_at < nowIso()) return null
  return s
}

/** Usuário desativado perde acesso imediatamente (RF-003): verificado a cada requisição. */
export function userFromToken(token: string | undefined) {
  const s = findSession(token)
  if (!s || s.kind !== 'USER' || !s.user_id) return null
  const user = db.get<UserRow>('SELECT * FROM users WHERE id = ?', s.user_id)
  return user && user.active ? user : null
}

export function customerFromToken(token: string | undefined) {
  const s = findSession(token)
  if (!s || s.kind !== 'CUSTOMER' || !s.customer_id) return null
  const customer = db.get<CustomerRow>('SELECT * FROM customers WHERE id = ?', s.customer_id)
  return customer && !customer.anonymized_at ? customer : null
}

/** OTP por telefone (RF-002): expiração 10 min, máx. 5 tentativas, invalidação após uso. */
export function requestOtp(storeId: number, rawPhone: string, meta: Meta) {
  const phone = normalizePhone(rawPhone)
  if (!phone) throw new AppError(400, 'INVALID_PHONE', 'Informe um telefone brasileiro válido com DDD.', { field: 'phone' })
  rateLimit(`otp:${meta.ip}`, 10, 10 * 60_000)
  rateLimit(`otp:${phone}`, 3, 5 * 60_000)
  const code = otpCode()
  db.run('UPDATE otp_codes SET used_at = ? WHERE store_id = ? AND phone = ? AND used_at IS NULL', nowIso(), storeId, phone)
  db.insert('otp_codes', {
    store_id: storeId,
    phone,
    code_hash: sha256(`${phone}:${code}`),
    expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
    created_at: nowIso(),
  })
  // Entrega do código via n8n/WhatsApp (template de autenticação). O código nunca vai para logs.
  enqueueEvent(storeId, 'auth.otp_requested', { type: 'customer_phone', id: phone }, { customer_phone: phone, code, store: getStore(storeId).name })
  return { phone, devCode: config.devExposeOtp ? code : undefined }
}

export function verifyOtp(storeId: number, rawPhone: string, code: string, name: string | undefined, meta: Meta) {
  const phone = normalizePhone(rawPhone)
  if (!phone) throw new AppError(400, 'INVALID_PHONE', 'Telefone inválido.')
  rateLimit(`otp-verify:${meta.ip}`, 20, 10 * 60_000)
  const otp = db.get<{ id: number; code_hash: string; attempts: number; expires_at: string }>(
    `SELECT id, code_hash, attempts, expires_at FROM otp_codes WHERE store_id = ? AND phone = ? AND used_at IS NULL ORDER BY id DESC LIMIT 1`,
    storeId,
    phone,
  )
  if (!otp || otp.expires_at < nowIso()) throw new AppError(400, 'OTP_EXPIRED', 'Código expirado. Solicite um novo.')
  if (otp.attempts >= 5) throw new AppError(429, 'OTP_LOCKED', 'Muitas tentativas. Solicite um novo código.')
  if (otp.code_hash !== sha256(`${phone}:${code.trim()}`)) {
    db.update('otp_codes', otp.id, { attempts: otp.attempts + 1 })
    throw new AppError(400, 'OTP_INVALID', 'Código incorreto.')
  }
  db.update('otp_codes', otp.id, { used_at: nowIso() })
  const store = getStore(storeId)
  let customer = db.get<CustomerRow>('SELECT * FROM customers WHERE store_id = ? AND phone = ?', storeId, phone)
  if (customer?.anonymized_at) throw new AppError(403, 'CUSTOMER_ANONYMIZED', 'Esta conta foi excluída.')
  if (!customer) {
    const now = nowIso()
    const id = db.insert('customers', {
      store_id: storeId,
      name: name?.trim() || 'Cliente',
      phone,
      marketing_consent: 0,
      created_at: now,
      updated_at: now,
    })
    db.insert('consents', { customer_id: id, type: 'TRANSACTIONAL', granted: 1, text_version: store.privacy_text_version, source: 'OTP_SIGNUP', created_at: now })
    customer = db.get<CustomerRow>('SELECT * FROM customers WHERE id = ?', id)!
  }
  return { token: createSession('CUSTOMER', customer.id, config.customerSessionDays, meta), customer }
}

export function requireUser(token: string | undefined) {
  const user = userFromToken(token)
  if (!user) throw unauthorized()
  return user
}
