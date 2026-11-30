// Domínio compartilhado entre backend e frontend.
// Fonte única para estados, transições e rótulos (DOCUMENT.md §6.2).

export const ORDER_STATUSES = [
  'DRAFT',
  'PENDING_PAYMENT',
  'PENDING_ACCEPTANCE',
  'CONFIRMED',
  'IN_PREPARATION',
  'READY',
  'OUT_FOR_DELIVERY',
  'READY_FOR_PICKUP',
  'COMPLETED',
  'CANCELLED',
  'REFUSED',
  'FAILED',
  'PROBLEM',
] as const
export type OrderStatus = (typeof ORDER_STATUSES)[number]

export const PAYMENT_STATUSES = ['PENDING', 'PAID', 'FAILED', 'EXPIRED', 'REFUND_PENDING', 'REFUNDED', 'ON_DELIVERY'] as const
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number]

export const PAYMENT_METHODS = ['PIX', 'CARD_ONLINE', 'CASH', 'CARD_ON_DELIVERY'] as const
export type PaymentMethod = (typeof PAYMENT_METHODS)[number]
export const ONLINE_METHODS: PaymentMethod[] = ['PIX', 'CARD_ONLINE']

export const FULFILLMENTS = ['DELIVERY', 'PICKUP'] as const
export type Fulfillment = (typeof FULFILLMENTS)[number]

export const ROLES = ['ADMIN', 'MANAGER', 'ATTENDANT', 'KITCHEN', 'EXPEDITION', 'COURIER'] as const
export type Role = (typeof ROLES)[number]

/** Transições permitidas (validadas sempre no backend). */
export const TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  DRAFT: ['PENDING_PAYMENT', 'PENDING_ACCEPTANCE'],
  PENDING_PAYMENT: ['PENDING_ACCEPTANCE', 'FAILED', 'CANCELLED'],
  PENDING_ACCEPTANCE: ['CONFIRMED', 'REFUSED', 'CANCELLED'],
  CONFIRMED: ['IN_PREPARATION', 'CANCELLED'],
  IN_PREPARATION: ['READY', 'PROBLEM', 'CANCELLED'],
  READY: ['OUT_FOR_DELIVERY', 'READY_FOR_PICKUP', 'PROBLEM'],
  OUT_FOR_DELIVERY: ['COMPLETED', 'PROBLEM'],
  READY_FOR_PICKUP: ['COMPLETED', 'PROBLEM'],
  PROBLEM: ['IN_PREPARATION', 'READY', 'OUT_FOR_DELIVERY', 'COMPLETED', 'CANCELLED'],
  COMPLETED: [],
  CANCELLED: [],
  REFUSED: [],
  FAILED: [],
}

/** Transições que exigem motivo. */
export const REASON_REQUIRED: OrderStatus[] = ['CANCELLED', 'REFUSED', 'PROBLEM']

export const FINAL_STATUSES: OrderStatus[] = ['COMPLETED', 'CANCELLED', 'REFUSED', 'FAILED']
export const ACTIVE_STATUSES: OrderStatus[] = [
  'PENDING_ACCEPTANCE',
  'CONFIRMED',
  'IN_PREPARATION',
  'READY',
  'OUT_FOR_DELIVERY',
  'READY_FOR_PICKUP',
  'PROBLEM',
]

export function canTransition(from: OrderStatus, to: OrderStatus) {
  return TRANSITIONS[from]?.includes(to) ?? false
}

export const STATUS_LABEL: Record<OrderStatus, string> = {
  DRAFT: 'Rascunho',
  PENDING_PAYMENT: 'Aguardando pagamento',
  PENDING_ACCEPTANCE: 'Aguardando confirmação',
  CONFIRMED: 'Confirmado',
  IN_PREPARATION: 'Em preparo',
  READY: 'Pronto',
  OUT_FOR_DELIVERY: 'Saiu para entrega',
  READY_FOR_PICKUP: 'Pronto para retirada',
  COMPLETED: 'Concluído',
  CANCELLED: 'Cancelado',
  REFUSED: 'Recusado',
  FAILED: 'Falhou',
  PROBLEM: 'Problema',
}

export const PAYMENT_STATUS_LABEL: Record<PaymentStatus, string> = {
  PENDING: 'Pendente',
  PAID: 'Pago',
  FAILED: 'Falhou',
  EXPIRED: 'Expirado',
  REFUND_PENDING: 'Reembolso pendente',
  REFUNDED: 'Reembolsado',
  ON_DELIVERY: 'Pagar na entrega/retirada',
}

export const PAYMENT_METHOD_LABEL: Record<PaymentMethod, string> = {
  PIX: 'Pix',
  CARD_ONLINE: 'Cartão online',
  CASH: 'Dinheiro',
  CARD_ON_DELIVERY: 'Cartão na entrega/retirada',
}

export const ROLE_LABEL: Record<Role, string> = {
  ADMIN: 'Administrador',
  MANAGER: 'Gerente',
  ATTENDANT: 'Atendente',
  KITCHEN: 'Cozinha',
  EXPEDITION: 'Expedição',
  COURIER: 'Entregador',
}

/**
 * Permissões por ação (RBAC — DOCUMENT.md §5.4).
 * A cozinha só aceita pedidos se `kitchen_can_accept` estiver ativo na loja (verificado à parte).
 */
export const PERMISSIONS = {
  'orders.view': ['ADMIN', 'MANAGER', 'ATTENDANT', 'KITCHEN', 'EXPEDITION', 'COURIER'],
  'orders.create': ['ADMIN', 'MANAGER', 'ATTENDANT'],
  'orders.accept': ['ADMIN', 'MANAGER', 'ATTENDANT', 'KITCHEN'],
  'orders.production': ['ADMIN', 'MANAGER', 'KITCHEN', 'EXPEDITION'],
  'orders.dispatch': ['ADMIN', 'MANAGER', 'EXPEDITION', 'COURIER'],
  'orders.cancel': ['ADMIN', 'MANAGER', 'ATTENDANT'],
  'orders.refund': ['ADMIN', 'MANAGER'],
  'orders.reopen': ['ADMIN', 'MANAGER'],
  'catalog.manage': ['ADMIN', 'MANAGER'],
  'inventory.manage': ['ADMIN', 'MANAGER'],
  'coupons.manage': ['ADMIN', 'MANAGER'],
  'customers.view': ['ADMIN', 'MANAGER', 'ATTENDANT'],
  'customers.manage': ['ADMIN', 'MANAGER'],
  'reports.view': ['ADMIN', 'MANAGER'],
  'cash.manage': ['ADMIN', 'MANAGER', 'ATTENDANT'],
  'settings.manage': ['ADMIN', 'MANAGER'],
  'store.pause': ['ADMIN', 'MANAGER', 'ATTENDANT'],
  'users.manage': ['ADMIN'],
  'integrations.manage': ['ADMIN'],
  'audit.view': ['ADMIN', 'MANAGER'],
} as const satisfies Record<string, readonly Role[]>
export type Permission = keyof typeof PERMISSIONS

export function hasPermission(role: Role, permission: Permission) {
  return (PERMISSIONS[permission] as readonly Role[]).includes(role)
}

/** Permissão necessária para mover um pedido para o status alvo. */
export function permissionForTarget(to: OrderStatus): Permission {
  switch (to) {
    case 'CONFIRMED':
    case 'REFUSED':
      return 'orders.accept'
    case 'IN_PREPARATION':
    case 'READY':
    case 'READY_FOR_PICKUP':
    case 'PROBLEM':
      return 'orders.production'
    case 'OUT_FOR_DELIVERY':
    case 'COMPLETED':
      return 'orders.dispatch'
    case 'CANCELLED':
      return 'orders.cancel'
    default:
      return 'orders.reopen'
  }
}

export const WEEKDAYS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado']

export const ALLERGENS = ['Peixe', 'Crustáceos', 'Soja', 'Gergelim', 'Glúten', 'Leite', 'Ovo', 'Amendoim'] as const
