// Erros padronizados (DOCUMENT.md §10.3).
export class AppError extends Error {
  status: number
  code: string
  details?: Record<string, unknown>
  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message)
    this.status = status
    this.code = code
    this.details = details
  }
}

export const badRequest = (code: string, message: string, details?: Record<string, unknown>) =>
  new AppError(400, code, message, details)
export const unauthorized = (message = 'Faça login para continuar.') => new AppError(401, 'UNAUTHENTICATED', message)
export const forbidden = (message = 'Você não tem permissão para esta ação.') => new AppError(403, 'FORBIDDEN', message)
export const notFound = (message = 'Registro não encontrado.') => new AppError(404, 'NOT_FOUND', message)
export const conflict = (code: string, message: string, details?: Record<string, unknown>) =>
  new AppError(409, code, message, details)
export const businessRule = (code: string, message: string, details?: Record<string, unknown>) =>
  new AppError(422, code, message, details)
export const tooMany = (message = 'Muitas tentativas. Aguarde um instante e tente novamente.') =>
  new AppError(429, 'RATE_LIMITED', message)
