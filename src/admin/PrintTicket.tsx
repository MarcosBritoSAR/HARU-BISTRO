import { useEffect } from 'react'
import { PAYMENT_METHOD_LABEL } from '../../shared/domain'
import { ErrorBlock, Spinner, useAsync } from '../components/ui'
import { api } from '../lib/api'
import { dateTime, formatPhone, money, time } from '../lib/format'
import type { OrderDetail } from '../lib/types'

/** Comanda para impressora térmica (80mm). A impressão é auxiliar: o painel continua sendo a fonte da operação. */
export function PrintTicket({ id }: { id: string }) {
  const { data: o, error } = useAsync(() => api<OrderDetail>(`/v1/admin/orders/${id}`), [id])
  useEffect(() => {
    if (!o) return
    void api(`/v1/admin/orders/${id}/print`, { body: {} }).catch(() => undefined)
    const t = setTimeout(() => window.print(), 300)
    return () => clearTimeout(t)
  }, [o, id])
  if (error) return <ErrorBlock error={error} />
  if (!o) return <Spinner />
  return (
    <div className="ticket">
      <h1>{o.publicNumber}</h1>
      <p className="center">{o.fulfillment === 'DELIVERY' ? 'ENTREGA' : 'RETIRADA'} · {dateTime(o.createdAt)}</p>
      {o.estimate.promisedAt && <p className="center"><b>Prometido: {time(o.estimate.promisedAt)}</b></p>}
      {(o.printCount ?? 0) > 0 && <p className="center">*** REIMPRESSÃO ***</p>}
      <hr />
      {o.items.map((i) => (
        <div key={i.id} className="t-item">
          <b>{i.quantity}x {i.name}</b>
          {i.options.map((op) => <div key={op.optionId}>  + {op.name}</div>)}
          {i.notes && <div>  OBS: {i.notes}</div>}
        </div>
      ))}
      {o.notes && <><hr /><p>OBS PEDIDO: {o.notes}</p></>}
      <hr />
      <p>{o.customer.name} · {formatPhone(o.customer.phone)}</p>
      {o.address && (
        <p>
          {o.address.street}, {o.address.number} {o.address.complement}<br />
          {o.address.district} · {o.address.zip}
          {o.address.reference && <><br />Ref: {o.address.reference}</>}
        </p>
      )}
      <hr />
      <p>Subtotal: {money(o.totals.subtotal)}</p>
      {o.totals.discount > 0 && <p>Desconto: -{money(o.totals.discount)}</p>}
      {o.totals.deliveryFee > 0 && <p>Entrega: {money(o.totals.deliveryFee)}</p>}
      <p><b>TOTAL: {money(o.totals.total)}</b></p>
      <p>Pagamento: {PAYMENT_METHOD_LABEL[o.paymentMethod]} {o.paymentStatus === 'PAID' ? '(PAGO)' : '(COBRAR)'}</p>
      {o.changeForCents ? <p>Troco para {money(o.changeForCents)}</p> : null}
      <button className="no-print btn btn-secondary btn-sm" onClick={() => window.print()}>Imprimir novamente</button>
    </div>
  )
}
