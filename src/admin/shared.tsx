import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react'
import { FINAL_STATUSES, type OrderStatus, type Permission } from '../../shared/domain'
import { confirmDialog, toast, toastError } from '../components/ui'
import { api } from '../lib/api'
import type { Me } from '../lib/types'

export const MeContext = createContext<{ me: Me; reloadMe: () => void } | null>(null)
export function useMe() {
  const ctx = useContext(MeContext)
  if (!ctx) throw new Error('MeContext ausente')
  return ctx
}
export function useCan() {
  const { me } = useMe()
  return (p: Permission) => me.permissions.includes(p)
}

export type OrderAction = {
  key: string
  label: string
  to: OrderStatus
  permission: Permission
  tone: 'primary' | 'secondary' | 'danger' | 'success'
  reason?: 'required' | 'optional'
  reasonOptions?: string[]
  needsCourier?: boolean
  confirm?: string
}

export const REFUSE_REASONS = ['Item indisponível', 'Fora da área de entrega', 'Loja sem capacidade no momento', 'Dados do pedido inconsistentes']
export const CANCEL_REASONS = ['Cliente desistiu', 'Item indisponível', 'Pagamento não confirmado', 'Endereço não localizado', 'Duplicado']
export const PROBLEM_REASONS = ['Falta de insumo', 'Erro na produção', 'Cliente não atende', 'Endereço não encontrado', 'Acidente/atraso do entregador']

/** Próximas ações permitidas para o status (espelha a máquina de estados do backend). */
export function nextActions(status: OrderStatus, fulfillment: 'DELIVERY' | 'PICKUP'): OrderAction[] {
  switch (status) {
    case 'PENDING_ACCEPTANCE':
      return [
        { key: 'accept', label: 'Aceitar pedido', to: 'CONFIRMED', permission: 'orders.accept', tone: 'primary' },
        { key: 'refuse', label: 'Recusar', to: 'REFUSED', permission: 'orders.accept', tone: 'danger', reason: 'required', reasonOptions: REFUSE_REASONS, confirm: 'Recusar pedido?' },
      ]
    case 'CONFIRMED':
      return [{ key: 'prep', label: 'Iniciar preparo', to: 'IN_PREPARATION', permission: 'orders.production', tone: 'primary' }]
    case 'IN_PREPARATION':
      return [
        { key: 'ready', label: 'Marcar como pronto', to: 'READY', permission: 'orders.production', tone: 'success' },
        { key: 'problem', label: 'Registrar problema', to: 'PROBLEM', permission: 'orders.production', tone: 'secondary', reason: 'required', reasonOptions: PROBLEM_REASONS, confirm: 'Registrar problema' },
      ]
    case 'READY':
      return fulfillment === 'DELIVERY'
        ? [{ key: 'dispatch', label: 'Despachar', to: 'OUT_FOR_DELIVERY', permission: 'orders.dispatch', tone: 'primary', needsCourier: true }]
        : [{ key: 'pickup', label: 'Disponível p/ retirada', to: 'READY_FOR_PICKUP', permission: 'orders.production', tone: 'primary' }]
    case 'OUT_FOR_DELIVERY':
      return [
        { key: 'delivered', label: 'Confirmar entrega', to: 'COMPLETED', permission: 'orders.dispatch', tone: 'success', confirm: 'Confirmar entrega?', reason: 'optional', reasonOptions: ['Entregue ao cliente', 'Entregue na portaria'] },
        { key: 'fail', label: 'Falha na entrega', to: 'PROBLEM', permission: 'orders.dispatch', tone: 'secondary', reason: 'required', reasonOptions: PROBLEM_REASONS, confirm: 'Registrar falha de entrega' },
      ]
    case 'READY_FOR_PICKUP':
      return [{ key: 'picked', label: 'Confirmar retirada', to: 'COMPLETED', permission: 'orders.dispatch', tone: 'success' }]
    case 'PROBLEM':
      return [
        { key: 'back', label: 'Voltar ao preparo', to: 'IN_PREPARATION', permission: 'orders.reopen', tone: 'secondary', reason: 'required', confirm: 'Reabrir para preparo' },
        { key: 'ready2', label: 'Marcar pronto', to: 'READY', permission: 'orders.reopen', tone: 'secondary', reason: 'required', confirm: 'Marcar como pronto' },
        ...(fulfillment === 'DELIVERY'
          ? [{ key: 'redeliver', label: 'Nova tentativa de entrega', to: 'OUT_FOR_DELIVERY' as OrderStatus, permission: 'orders.reopen' as Permission, tone: 'secondary' as const, reason: 'required' as const, confirm: 'Nova tentativa de entrega' }]
          : []),
        { key: 'complete', label: 'Concluir', to: 'COMPLETED', permission: 'orders.reopen', tone: 'secondary', reason: 'required', confirm: 'Concluir pedido' },
      ]
    default:
      return []
  }
}

export const canCancel = (status: OrderStatus) => !FINAL_STATUSES.includes(status) && status !== 'DRAFT'

/** Executa uma ação de status com confirmação/motivo quando necessário. */
export async function runAction(orderId: string, action: OrderAction, version?: number, courierId?: number) {
  let reason: string | undefined
  if (action.reason || action.confirm) {
    const r = await confirmDialog({
      title: action.confirm ?? action.label,
      reason: action.reason,
      reasonOptions: action.reasonOptions,
      danger: action.tone === 'danger',
      confirmLabel: action.label,
    })
    if (r === null) return false
    reason = r || undefined
  }
  try {
    if (action.to === 'CONFIRMED') await api(`/v1/admin/orders/${orderId}/accept`, { body: { version } })
    else if (action.to === 'REFUSED') await api(`/v1/admin/orders/${orderId}/refuse`, { body: { reason } })
    else await api(`/v1/admin/orders/${orderId}/status`, { body: { to: action.to, reason, courierId, version, evidence: action.to === 'COMPLETED' ? reason : undefined } })
    toast(`${action.label}: feito.`)
    return true
  } catch (e) {
    toastError(e)
    return false
  }
}

export async function cancelOrder(orderId: string) {
  const reason = await confirmDialog({
    title: 'Cancelar pedido?',
    message: 'O estoque será estornado e, se houver pagamento online aprovado, o reembolso será solicitado.',
    reason: 'required',
    reasonOptions: CANCEL_REASONS,
    danger: true,
    confirmLabel: 'Cancelar pedido',
  })
  if (reason === null) return false
  try {
    await api(`/v1/admin/orders/${orderId}/cancel`, { body: { reason } })
    toast('Pedido cancelado.')
    return true
  } catch (e) {
    toastError(e)
    return false
  }
}

/** Tempo real via SSE + polling de segurança. */
export function useLive(onChange: (event: { type: string; orderId?: string }) => void, pollMs = 20_000) {
  const ref = useRef(onChange)
  ref.current = onChange
  useEffect(() => {
    let es: EventSource | null = null
    let retry: ReturnType<typeof setTimeout> | undefined
    const connect = () => {
      es = new EventSource('/v1/admin/stream')
      es.addEventListener('change', (e) => ref.current(JSON.parse((e as MessageEvent).data)))
      es.onerror = () => {
        es?.close()
        retry = setTimeout(connect, 5000)
      }
    }
    connect()
    const poll = setInterval(() => ref.current({ type: 'poll' }), pollMs)
    return () => {
      es?.close()
      clearTimeout(retry)
      clearInterval(poll)
    }
  }, [pollMs])
}

let audioCtx: AudioContext | null = null
/** Alerta sonoro de novo pedido (não substitui o alerta visual). */
export function beep() {
  try {
    audioCtx ??= new AudioContext()
    const ctx = audioCtx
    ;[0, 0.22].forEach((offset) => {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.frequency.value = 880
      gain.gain.setValueAtTime(0.0001, ctx.currentTime + offset)
      gain.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + offset + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + offset + 0.18)
      osc.connect(gain).connect(ctx.destination)
      osc.start(ctx.currentTime + offset)
      osc.stop(ctx.currentTime + offset + 0.2)
    })
  } catch {
    // navegador sem áudio
  }
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <div className="page-header">
      <div>
        <h1>{title}</h1>
        {subtitle && <p className="muted">{subtitle}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </div>
  )
}
