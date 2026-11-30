import type { FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { hasPermission, type Permission } from '../shared/domain.ts'
import { config } from './config.ts'
import { AppError, forbidden, unauthorized } from './lib/errors.ts'
import { customerFromToken, userFromToken, type CustomerRow, type UserRow } from './services/auth.ts'
import type { Actor } from './services/context.ts'
import { getDefaultStoreId } from './services/store.ts'

export const STAFF_COOKIE = 'haru_staff'
export const CUSTOMER_COOKIE = 'haru_customer'

export function cookieOptions(days: number) {
  return {
    path: '/',
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: config.isProd,
    maxAge: days * 86_400,
  }
}

function meta(req: FastifyRequest) {
  return { ip: req.ip, userAgent: req.headers['user-agent'], requestId: req.id }
}

export function requestMeta(req: FastifyRequest) {
  return { ip: req.ip, userAgent: req.headers['user-agent'] }
}

export function staffUser(req: FastifyRequest): UserRow | null {
  return userFromToken(req.cookies[STAFF_COOKIE])
}

export function customerUser(req: FastifyRequest): CustomerRow | null {
  return customerFromToken(req.cookies[CUSTOMER_COOKIE])
}

export function userActor(req: FastifyRequest, user: UserRow): Actor {
  return { type: 'USER', id: user.id, name: user.name, role: user.role, storeId: user.store_id, ...meta(req) }
}

/** Toda rota interna verifica identidade, loja e permissão (RF-004). */
export function requireStaff(req: FastifyRequest, permission?: Permission) {
  const user = staffUser(req)
  if (!user) throw unauthorized()
  if (permission && !hasPermission(user.role, permission)) throw forbidden()
  return { user, actor: userActor(req, user) }
}

export function publicActor(req: FastifyRequest): Actor {
  const storeId = getDefaultStoreId()
  const customer = customerUser(req)
  if (customer) return { type: 'CUSTOMER', id: customer.id, name: customer.name, storeId, ...meta(req) }
  return { type: 'GUEST', name: 'Cliente', storeId, ...meta(req) }
}

export function parse<S extends z.ZodType>(schema: S, data: unknown): z.infer<S> {
  const result = schema.safeParse(data ?? {})
  if (!result.success) {
    const issue = result.error.issues[0]
    throw new AppError(400, 'VALIDATION_ERROR', issue?.message ?? 'Dados inválidos.', {
      field: issue?.path.join('.'),
      issues: result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    })
  }
  return result.data
}

export function errorHandler(error: unknown, req: FastifyRequest, reply: FastifyReply) {
  if (error instanceof AppError) {
    return reply.status(error.status).send({
      error: { code: error.code, message: error.message, details: error.details, request_id: req.id },
    })
  }
  const err = error as { statusCode?: number; message?: string; code?: string }
  if (err.statusCode && err.statusCode < 500) {
    return reply.status(err.statusCode).send({
      error: { code: err.code ?? 'BAD_REQUEST', message: 'Requisição inválida.', request_id: req.id },
    })
  }
  req.log.error({ err: error }, 'erro interno')
  return reply.status(500).send({
    error: { code: 'INTERNAL_ERROR', message: 'Erro interno. Tente novamente em instantes.', request_id: req.id },
  })
}

// ---------- Schemas comuns ----------
export const zText = (max: number, label = 'Campo') => z.string().trim().max(max, `${label}: máximo de ${max} caracteres.`)
export const zRequired = (max: number, label: string) => zText(max, label).min(1, `${label} é obrigatório.`)
export const zCents = z.number().int().min(0).max(100_000_000)
export const zId = z.coerce.number().int().positive()
export const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data inválida (AAAA-MM-DD).')
export const zTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Horário inválido (HH:MM).')

export const addressSchema = z.object({
  street: zRequired(120, 'Logradouro'),
  number: zRequired(20, 'Número'),
  complement: zText(80).nullish(),
  district: zRequired(80, 'Bairro'),
  city: zRequired(80, 'Cidade'),
  state: z.string().trim().length(2, 'UF deve ter 2 letras.').transform((s) => s.toUpperCase()),
  zip: z.string().trim().regex(/^\d{5}-?\d{3}$/, 'CEP inválido.'),
  reference: zText(120).nullish(),
})

export const cartItemSchema = z.object({
  productId: z.number().int().positive(),
  quantity: z.number().int().min(1).max(50),
  optionIds: z.array(z.number().int().positive()).max(30).optional(),
  notes: zText(200, 'Observação').optional(),
})
