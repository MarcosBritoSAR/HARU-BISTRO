import { Bike, Check, Pencil, Printer, XCircle } from 'lucide-react'
import { useEffect, useState } from 'react'
import { PAYMENT_METHOD_LABEL, PAYMENT_STATUS_LABEL, STATUS_LABEL, type OrderStatus, type PaymentStatus } from '../../shared/domain'
import { Button, Drawer, ErrorBlock, Field, Modal, Select, Spinner, Textarea, toast, toastError, useAsync } from '../components/ui'
import { api } from '../lib/api'
import { dateTime, formatPhone, money, time } from '../lib/format'
import type { OrderCard, OrderDetail } from '../lib/types'
import { LinesEditor, type PickedLine } from './ProductPicker'
import { canCancel, cancelOrder, nextActions, runAction, useCan, useLive, type OrderAction } from './shared'

const EVENT_LABEL: Record<string, string> = {
  CREATED: 'Pedido criado',
  PAYMENT_CREATED: 'Cobrança criada',
  PAYMENT_APPROVED: 'Pagamento aprovado',
  PAYMENT_DECLINED: 'Pagamento recusado',
  PAYMENT_EXPIRED: 'Pagamento expirado',
  REFUNDED: 'Estorno concluído',
  PRINTED: 'Impresso',
  REPRINTED: 'Reimpresso',
  EDITED: 'Pedido editado',
  NOTIFICATION_SENT: 'Notificação enviada',
  NOTIFICATION_FAILED: 'Falha na notificação',
}

export function OrderDrawer({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const can = useCan()
  const { data: order, error, reload } = useAsync(() => api<OrderDetail>(`/v1/admin/orders/${id}`), [id])
  const [dispatching, setDispatching] = useState(false)
  const [editing, setEditing] = useState(false)
  useLive((e) => {
    if (!e.orderId || e.orderId === id) void reload(true)
  })

  const refresh = () => {
    void reload(true)
    onChanged()
  }

  const act = async (action: OrderAction) => {
    if (action.needsCourier) return setDispatching(true)
    if (await runAction(id, action, order?.version)) refresh()
  }

  const toggleItem = async (itemId: number, ready: boolean) => {
    try {
      await api(`/v1/admin/orders/${id}/items/${itemId}/ready`, { body: { ready } })
      refresh()
    } catch (e) {
      toastError(e)
    }
  }

  const print = () => {
    window.open(`/admin/imprimir/${id}`, '_blank', 'width=420,height=700')
    setTimeout(refresh, 1500)
  }

  return (
    <Drawer title={order ? `Pedido ${order.publicNumber}` : 'Pedido'} onClose={onClose}>
      {error ? <ErrorBlock error={error} onRetry={reload} /> : !order ? <Spinner /> : (
        <div className="order-detail">
          <div className="detail-status">
            <span className={`badge status-${order.status.toLowerCase()}`}>{STATUS_LABEL[order.status]}</span>
            <span className="badge">{order.fulfillment === 'DELIVERY' ? 'Entrega' : 'Retirada'}</span>
            <span className="badge">{order.origin === 'WEB' ? 'Site' : order.origin === 'PHONE' ? 'Telefone' : order.origin}</span>
            {order.estimate.promisedAt && !['COMPLETED', 'CANCELLED', 'REFUSED', 'FAILED'].includes(order.status) && (
              <span className="muted small">Prometido até {time(order.estimate.promisedAt)}</span>
            )}
          </div>
          {order.problemReason && order.status === 'PROBLEM' && <p className="notice-inline danger">Problema: {order.problemReason}</p>}
          {order.cancelReason && <p className="notice-inline">Motivo: {order.cancelReason}</p>}

          <div className="detail-actions">
            {nextActions(order.status, order.fulfillment)
              .filter((a) => can(a.permission))
              .map((a) => (
                <Button key={a.key} variant={a.tone === 'danger' ? 'danger' : a.tone === 'success' ? 'success' : a.tone === 'primary' ? 'primary' : 'secondary'} onClick={() => act(a)}>
                  {a.needsCourier && <Bike size={15} />} {a.label}
                </Button>
              ))}
            <Button variant="ghost" onClick={print}><Printer size={15} /> {order.printCount ? 'Reimprimir' : 'Imprimir'}</Button>
            {can('orders.cancel') && ['PENDING_ACCEPTANCE', 'CONFIRMED'].includes(order.status) && !(order.paymentStatus === 'PAID' && ['PIX', 'CARD_ONLINE'].includes(order.paymentMethod)) && (
              <Button variant="ghost" onClick={() => setEditing(true)}><Pencil size={15} /> Editar itens</Button>
            )}
            {can('orders.cancel') && canCancel(order.status) && (
              <Button variant="ghost" className="danger-text" onClick={async () => (await cancelOrder(id)) && refresh()}><XCircle size={15} /> Cancelar</Button>
            )}
          </div>

          <section>
            <h3 className="section-title">Itens</h3>
            <ul className="kitchen-items">
              {order.items.map((i) => {
                const toggleable = can('orders.production') && ['CONFIRMED', 'IN_PREPARATION', 'PROBLEM'].includes(order.status)
                return (
                  <li key={i.id} className={i.ready ? 'ready' : ''}>
                    {toggleable ? (
                      <button className={`check-btn ${i.ready ? 'on' : ''}`} onClick={() => toggleItem(i.id, !i.ready)} aria-label={i.ready ? 'Desmarcar item' : 'Marcar item pronto'}>
                        {i.ready && <Check size={14} />}
                      </button>
                    ) : null}
                    <div className="grow">
                      <strong>{i.quantity}x {i.name}</strong>
                      {i.options.length > 0 && <small>{i.options.map((o) => `${o.groupName}: ${o.name}`).join(' · ')}</small>}
                      {i.notes && <small className="note">Obs.: {i.notes}</small>}
                      {i.allergens.length > 0 && <small className="allergen">Alergênicos: {i.allergens.join(', ')}</small>}
                    </div>
                    <span>{money(i.totalCents)}</span>
                  </li>
                )
              })}
            </ul>
            {order.notes && <p className="note-box"><strong>Observação do pedido:</strong> {order.notes}</p>}
            <div className="summary-totals">
              <div><span>Subtotal</span><span>{money(order.totals.subtotal)}</span></div>
              {order.totals.discount > 0 && <div className="discount"><span>Desconto {order.couponCode && `(${order.couponCode})`}</span><span>− {money(order.totals.discount)}</span></div>}
              {order.fulfillment === 'DELIVERY' && <div><span>Taxa de entrega</span><span>{money(order.totals.deliveryFee)}</span></div>}
              <div className="total"><span>Total</span><strong>{money(order.totals.total)}</strong></div>
              {order.costCents != null && can('reports.view') && <div className="muted small"><span>CMV teórico</span><span>{money(order.costCents)}</span></div>}
            </div>
          </section>

          <section className="detail-grid">
            <div>
              <h3 className="section-title">Cliente</h3>
              <p><strong>{order.customer.name}</strong></p>
              <p><a href={`tel:${order.customer.phone}`}>{formatPhone(order.customer.phone)}</a></p>
              <a className="small" href={`https://wa.me/${order.customer.phone.replace(/\D/g, '')}`} target="_blank" rel="noreferrer">Abrir WhatsApp</a>
            </div>
            <div>
              <h3 className="section-title">Pagamento</h3>
              <p>{PAYMENT_METHOD_LABEL[order.paymentMethod]}</p>
              <p className={`pay-status ${order.paymentStatus.toLowerCase()}`}>{PAYMENT_STATUS_LABEL[order.paymentStatus as PaymentStatus] ?? order.paymentStatus}</p>
              {order.changeForCents ? <p className="small">Troco para {money(order.changeForCents)} (levar {money(order.changeForCents - order.totals.total)})</p> : null}
            </div>
            {order.fulfillment === 'DELIVERY' && order.address && (
              <div className="span-2">
                <h3 className="section-title">Endereço {order.zoneName && <small>· {order.zoneName}</small>}</h3>
                <p>
                  {order.address.street}, {order.address.number}
                  {order.address.complement ? ` — ${order.address.complement}` : ''}
                </p>
                <p>{order.address.district} · {order.address.city}/{order.address.state} · {order.address.zip}</p>
                {order.address.reference && <p className="small">Ref.: {order.address.reference}</p>}
                <a className="small" target="_blank" rel="noreferrer" href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${order.address.street}, ${order.address.number}, ${order.address.district}, ${order.address.city}`)}`}>
                  Abrir no mapa
                </a>
                {order.courierName && <p className="small">Entregador: {order.courierName}{order.deliveryAttempts ? ` · ${order.deliveryAttempts} tentativa(s)` : ''}</p>}
              </div>
            )}
          </section>

          <section>
            <h3 className="section-title">Linha do tempo</h3>
            <ul className="timeline">
              {order.timeline.map((t, i) => (
                <li key={i}>
                  <time>{dateTime(t.at)}</time>
                  <span>
                    {t.type === 'STATUS_CHANGED' ? `${STATUS_LABEL[t.from as OrderStatus] ?? t.from} → ${STATUS_LABEL[t.to as OrderStatus] ?? t.to}` : EVENT_LABEL[t.type] ?? t.type}
                    {t.actor && <em> · {t.actor}</em>}
                    {t.reason && <small> — {t.reason}</small>}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        </div>
      )}
      {dispatching && order && (
        <DispatchModal
          order={{ id: order.id, publicNumber: order.publicNumber, version: order.version ?? 0 } as OrderCard}
          onClose={() => setDispatching(false)}
          onDone={refresh}
        />
      )}
      {editing && order && <EditOrderModal order={order} onClose={() => setEditing(false)} onDone={refresh} />}
    </Drawer>
  )
}

export function DispatchModal({ order, onClose, onDone }: { order: Pick<OrderCard, 'id' | 'publicNumber' | 'version'>; onClose: () => void; onDone: () => void }) {
  const { data: couriers } = useAsync(() => api<{ id: number; name: string }[]>('/v1/admin/couriers'))
  const [courierId, setCourierId] = useState<string>('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (couriers?.length && !courierId) setCourierId(String(couriers[0].id))
  }, [couriers, courierId])
  const submit = async () => {
    setBusy(true)
    try {
      await api(`/v1/admin/orders/${order.id}/status`, { body: { to: 'OUT_FOR_DELIVERY', courierId: courierId ? Number(courierId) : undefined } })
      toast(`Pedido ${order.publicNumber} despachado.`)
      onDone()
      onClose()
    } catch (e) {
      toastError(e)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title={`Despachar ${order.publicNumber}`} onClose={onClose} size="sm" footer={<Button loading={busy} onClick={submit}><Bike size={15} /> Confirmar saída</Button>}>
      <p className="muted small">Confira itens, pagamento e endereço antes de despachar.</p>
      <Field label="Entregador">
        <Select value={courierId} onChange={(e) => setCourierId(e.target.value)}>
          <option value="">Parceiro externo / não informado</option>
          {couriers?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </Select>
      </Field>
    </Modal>
  )
}

function EditOrderModal({ order, onClose, onDone }: { order: OrderDetail; onClose: () => void; onDone: () => void }) {
  const [lines, setLines] = useState<PickedLine[]>(
    order.items.map((i) => ({
      key: String(i.id),
      productId: i.productId!,
      name: i.name,
      quantity: i.quantity,
      optionIds: i.options.map((o) => o.optionId),
      optionNames: i.options.map((o) => o.name),
      notes: i.notes ?? '',
      unitPriceCents: i.unitPriceCents + i.optionsPriceCents,
    })),
  )
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    setBusy(true)
    try {
      await api(`/v1/admin/orders/${order.id}`, {
        method: 'PATCH',
        body: { reason, items: lines.map((l) => ({ productId: l.productId, quantity: l.quantity, optionIds: l.optionIds, notes: l.notes || undefined })) },
      })
      toast('Pedido atualizado. Total e estoque recalculados.')
      onDone()
      onClose()
    } catch (e) {
      toastError(e)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title={`Editar ${order.publicNumber}`}
      onClose={onClose}
      size="lg"
      footer={<Button loading={busy} disabled={!reason.trim() || !lines.length} onClick={submit}>Salvar alterações</Button>}
    >
      <p className="muted small">Preços são recalculados pelo cardápio atual. O cliente deve ser avisado sobre a mudança de valor.</p>
      <LinesEditor lines={lines} onChange={setLines} />
      <Field label="Motivo da edição (obrigatório)">
        <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} />
      </Field>
    </Modal>
  )
}
