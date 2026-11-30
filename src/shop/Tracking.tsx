import { Check, Copy, CreditCard, MessageCircle, Phone, RefreshCw, XCircle } from 'lucide-react'
import { useEffect, useState } from 'react'
import { PAYMENT_METHOD_LABEL, PAYMENT_STATUS_LABEL, type OrderStatus, type PaymentStatus } from '../../shared/domain'
import { Button, confirmDialog, ErrorBlock, Spinner, toast, toastError } from '../components/ui'
import { api } from '../lib/api'
import { dateTime, money, time } from '../lib/format'
import { Link } from '../lib/router'
import type { OrderDetail } from '../lib/types'
import { ShopHeader } from './ShopHeader'
import { useStorefront } from './useStore'

const STEPS_DELIVERY: { status: OrderStatus[]; label: string }[] = [
  { status: ['PENDING_ACCEPTANCE'], label: 'Recebido' },
  { status: ['CONFIRMED'], label: 'Confirmado' },
  { status: ['IN_PREPARATION'], label: 'Em preparo' },
  { status: ['READY', 'OUT_FOR_DELIVERY'], label: 'Saiu para entrega' },
  { status: ['COMPLETED'], label: 'Entregue' },
]
const STEPS_PICKUP: { status: OrderStatus[]; label: string }[] = [
  { status: ['PENDING_ACCEPTANCE'], label: 'Recebido' },
  { status: ['CONFIRMED'], label: 'Confirmado' },
  { status: ['IN_PREPARATION'], label: 'Em preparo' },
  { status: ['READY', 'READY_FOR_PICKUP'], label: 'Pronto para retirar' },
  { status: ['COMPLETED'], label: 'Retirado' },
]
const ORDER: OrderStatus[] = ['PENDING_PAYMENT', 'PENDING_ACCEPTANCE', 'CONFIRMED', 'IN_PREPARATION', 'READY', 'OUT_FOR_DELIVERY', 'READY_FOR_PICKUP', 'COMPLETED']

function headline(o: OrderDetail) {
  switch (o.status) {
    case 'PENDING_PAYMENT':
      return o.paymentMethod === 'PIX' ? 'Aguardando pagamento do Pix' : 'Aguardando pagamento'
    case 'PENDING_ACCEPTANCE':
      return 'Pedido recebido! Aguardando confirmação da loja'
    case 'CONFIRMED':
      return 'Pedido confirmado'
    case 'IN_PREPARATION':
      return 'Seu pedido está sendo preparado'
    case 'READY':
      return o.fulfillment === 'DELIVERY' ? 'Pronto! Aguardando o entregador' : 'Pronto para retirada'
    case 'OUT_FOR_DELIVERY':
      return 'Saiu para entrega'
    case 'READY_FOR_PICKUP':
      return 'Pronto para retirada'
    case 'COMPLETED':
      return o.fulfillment === 'DELIVERY' ? 'Pedido entregue. Bom apetite!' : 'Pedido retirado. Bom apetite!'
    case 'CANCELLED':
      return 'Pedido cancelado'
    case 'REFUSED':
      return 'A loja não pôde aceitar seu pedido'
    case 'FAILED':
      return 'Pagamento não concluído'
    case 'PROBLEM':
      return 'Tivemos um imprevisto — a loja vai falar com você'
    default:
      return o.statusLabel
  }
}

export function Tracking({ token }: { token: string }) {
  const { store } = useStorefront()
  const [order, setOrder] = useState<OrderDetail | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [now, setNow] = useState(Date.now())
  const [busy, setBusy] = useState(false)

  const load = async () => {
    try {
      setOrder(await api<OrderDetail>(`/v1/orders/track/${encodeURIComponent(token)}`))
      setError(null)
    } catch (e) {
      setError(e)
    }
  }

  useEffect(() => {
    void load()
    const poll = setInterval(() => document.visibilityState === 'visible' && void load(), 6000)
    const clock = setInterval(() => setNow(Date.now()), 1000)
    return () => {
      clearInterval(poll)
      clearInterval(clock)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token])

  if (error && !order) return <div className="page-center"><ErrorBlock error={error} onRetry={load} /></div>
  if (!order) return <div className="page-center"><Spinner label="Carregando pedido…" /></div>

  const final = ['CANCELLED', 'REFUSED', 'FAILED'].includes(order.status)
  const steps = order.fulfillment === 'DELIVERY' ? STEPS_DELIVERY : STEPS_PICKUP
  const currentIdx = ORDER.indexOf(order.status)
  const stepState = (s: OrderStatus[]) => {
    const idx = Math.max(...s.map((x) => ORDER.indexOf(x)))
    const minIdx = Math.min(...s.map((x) => ORDER.indexOf(x)))
    if (currentIdx > idx) return 'done'
    if (currentIdx >= minIdx) return 'current'
    return ''
  }
  const pixRemaining = order.payment?.expiresAt ? Math.max(0, Math.floor((new Date(order.payment.expiresAt).getTime() - now) / 1000)) : 0
  const whatsapp = order.store?.whatsapp?.replace(/\D/g, '')

  const cancel = async () => {
    const reason = await confirmDialog({
      title: 'Cancelar pedido?',
      message: 'Se o pagamento já foi feito online, o estorno será solicitado automaticamente.',
      confirmLabel: 'Cancelar pedido',
      danger: true,
      reason: 'optional',
      reasonOptions: ['Mudei de ideia', 'Demora na confirmação', 'Errei o endereço', 'Errei os itens'],
    })
    if (reason === null) return
    setBusy(true)
    try {
      setOrder({ ...order, ...(await api<OrderDetail>(`/v1/orders/track/${token}/cancel`, { body: { reason } })) })
      toast('Pedido cancelado.')
    } catch (e) {
      toastError(e)
    } finally {
      setBusy(false)
      void load()
    }
  }

  const simulate = async (result: 'approved' | 'declined') => {
    setBusy(true)
    try {
      await api(`/v1/orders/track/${token}/simulate-payment`, { body: { result } })
      await load()
    } catch (e) {
      toastError(e)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="app-shell">
      <ShopHeader store={store} back={{ to: '/', label: 'Cardápio' }} />
      <main className="tracking-page">
        <section className={`card tracking-hero ${final ? 'final' : ''} status-${order.status.toLowerCase()}`}>
          <span className="eyebrow">PEDIDO {order.publicNumber}</span>
          <h1>{headline(order)}</h1>
          {!final && order.status !== 'COMPLETED' && order.estimate.promisedAt && order.status !== 'PENDING_PAYMENT' && (
            <p className="muted">
              Previsão: até <strong>{time(order.estimate.promisedAt)}</strong> ({order.estimate.min}–{order.estimate.max} min a partir do pedido)
            </p>
          )}
          {order.cancelReason && final && <p className="muted">Motivo: {order.cancelReason}</p>}
          {order.status === 'PROBLEM' && order.problemReason && <p className="muted">{order.problemReason}</p>}

          {!final && order.status !== 'PENDING_PAYMENT' && (
            <ol className="steps" aria-label="Andamento do pedido">
              {steps.map((s) => (
                <li key={s.label} className={stepState(s.status)}>
                  <span className="step-dot">{stepState(s.status) === 'done' ? <Check size={13} /> : null}</span>
                  <span>{s.label}</span>
                </li>
              ))}
            </ol>
          )}

          {order.status === 'PENDING_PAYMENT' && order.payment?.method === 'PIX' && order.payment.pixCode && (
            <div className="pix-box">
              {order.payment.pixQr && <img src={order.payment.pixQr} alt="QR Code Pix" width={220} height={220} />}
              <div>
                <p>
                  Abra o app do seu banco, escolha <strong>Pix &gt; Ler QR Code</strong> ou use o código copia e cola:
                </p>
                <div className="pix-code">
                  <code>{order.payment.pixCode}</code>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      void navigator.clipboard?.writeText(order.payment!.pixCode!)
                      toast('Código Pix copiado!')
                    }}
                  >
                    <Copy size={14} /> Copiar
                  </Button>
                </div>
                <p className={pixRemaining < 120 ? 'warn' : 'muted'}>
                  {pixRemaining > 0 ? `Expira em ${Math.floor(pixRemaining / 60)}:${String(pixRemaining % 60).padStart(2, '0')}` : 'Código expirado — verificando…'} · Valor {money(order.payment.amountCents)}
                </p>
                <p className="muted small">A confirmação é automática. Esta página atualiza sozinha.</p>
              </div>
            </div>
          )}

          {order.status === 'PENDING_PAYMENT' && order.payment?.method === 'CARD_ONLINE' && (
            <div className="pix-box">
              <CreditCard size={42} />
              <div>
                <p>Conclua o pagamento com cartão no ambiente seguro do provedor.</p>
                {!order.simulatePayments && <p className="muted small">Aguardando confirmação do provedor de pagamento…</p>}
              </div>
            </div>
          )}

          {order.simulatePayments && order.status === 'PENDING_PAYMENT' && (
            <div className="sandbox">
              <strong>Ambiente de homologação</strong> — simule a resposta do gateway:
              <div className="row">
                <Button size="sm" variant="success" loading={busy} onClick={() => simulate('approved')}>Aprovar pagamento</Button>
                <Button size="sm" variant="ghost" loading={busy} onClick={() => simulate('declined')}>Recusar</Button>
              </div>
            </div>
          )}

          <div className="tracking-actions">
            <Button variant="ghost" size="sm" onClick={load}><RefreshCw size={14} /> Atualizar</Button>
            {whatsapp && (
              <a className="btn btn-secondary btn-sm" href={`https://wa.me/${whatsapp}?text=${encodeURIComponent(`Olá! Sobre o pedido ${order.publicNumber}`)}`} target="_blank" rel="noreferrer">
                <MessageCircle size={14} /> Falar com a loja
              </a>
            )}
            {order.store?.phone && (
              <a className="btn btn-ghost btn-sm" href={`tel:${order.store.phone.replace(/\D/g, '')}`}><Phone size={14} /> Ligar</a>
            )}
            {order.cancellableByCustomer && (
              <Button variant="ghost" size="sm" className="danger-text" loading={busy} onClick={cancel}><XCircle size={14} /> Cancelar pedido</Button>
            )}
          </div>
        </section>

        <div className="tracking-grid">
          <section className="card">
            <h2 className="card-title">Itens</h2>
            <ul className="summary-lines">
              {order.items.map((i) => (
                <li key={i.id}>
                  <span>
                    <b>{i.quantity}x</b> {i.name}
                    {i.options.length > 0 && <small>{i.options.map((o) => o.name).join(', ')}</small>}
                    {i.notes && <small className="note">Obs.: {i.notes}</small>}
                  </span>
                  <span>{money(i.totalCents)}</span>
                </li>
              ))}
            </ul>
            <div className="summary-totals">
              <div><span>Subtotal</span><span>{money(order.totals.subtotal)}</span></div>
              {order.totals.discount > 0 && <div className="discount"><span>Desconto {order.couponCode ? `(${order.couponCode})` : ''}</span><span>− {money(order.totals.discount)}</span></div>}
              {order.fulfillment === 'DELIVERY' && <div><span>Entrega</span><span>{order.totals.deliveryFee ? money(order.totals.deliveryFee) : 'Grátis'}</span></div>}
              <div className="total"><span>Total</span><strong>{money(order.totals.total)}</strong></div>
            </div>
          </section>

          <section className="card">
            <h2 className="card-title">Detalhes</h2>
            <dl className="details">
              <dt>Pagamento</dt>
              <dd>
                {PAYMENT_METHOD_LABEL[order.paymentMethod]} · {PAYMENT_STATUS_LABEL[order.paymentStatus as PaymentStatus] ?? order.paymentStatus}
                {order.changeForCents ? ` · troco para ${money(order.changeForCents)}` : ''}
              </dd>
              <dt>{order.fulfillment === 'DELIVERY' ? 'Entrega em' : 'Retirada em'}</dt>
              <dd>
                {order.fulfillment === 'DELIVERY' && order.address
                  ? `${order.address.street}, ${order.address.number}${order.address.complement ? ` — ${order.address.complement}` : ''} · ${order.address.district}`
                  : order.store?.address}
              </dd>
              {order.courierName && order.status === 'OUT_FOR_DELIVERY' && (
                <>
                  <dt>Entregador</dt>
                  <dd>{order.courierName}</dd>
                </>
              )}
              <dt>Feito em</dt>
              <dd>{dateTime(order.createdAt)}</dd>
            </dl>
            <h3 className="section-title">Histórico</h3>
            <ul className="timeline">
              {order.timeline.map((t, i) => (
                <li key={i}>
                  <time>{time(t.at)}</time>
                  <span>
                    {t.type === 'CREATED' ? 'Pedido criado' : t.type === 'PAYMENT_APPROVED' ? 'Pagamento aprovado' : t.type === 'REFUNDED' ? 'Estorno realizado' : `${statusText(t.to)}`}
                    {t.reason ? ` — ${t.reason}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        </div>
        <p className="center muted small">
          Guarde este link para acompanhar o pedido. <Link to="/">Fazer outro pedido</Link>
        </p>
      </main>
    </div>
  )
}

const statusText = (s: string | null) =>
  ({
    PENDING_ACCEPTANCE: 'Aguardando confirmação',
    CONFIRMED: 'Confirmado pela loja',
    IN_PREPARATION: 'Preparo iniciado',
    READY: 'Pedido pronto',
    OUT_FOR_DELIVERY: 'Saiu para entrega',
    READY_FOR_PICKUP: 'Pronto para retirada',
    COMPLETED: 'Concluído',
    CANCELLED: 'Cancelado',
    REFUSED: 'Recusado pela loja',
    FAILED: 'Pagamento não concluído',
    PROBLEM: 'Imprevisto registrado',
  })[s ?? ''] ?? s ?? ''
