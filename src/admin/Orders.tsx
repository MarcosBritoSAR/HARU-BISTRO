import { Plus, Search } from 'lucide-react'
import { useState } from 'react'
import { ORDER_STATUSES, PAYMENT_METHOD_LABEL, STATUS_LABEL, type OrderStatus } from '../../shared/domain'
import { Button, Empty, ErrorBlock, Input, Select, Spinner, useAsync } from '../components/ui'
import { api } from '../lib/api'
import { addDays, dateTime, money, todayLocal } from '../lib/format'
import { Link } from '../lib/router'
import type { OrderCard } from '../lib/types'
import { OrderDrawer } from './OrderDrawer'
import { PageHeader, useCan } from './shared'

export function OrdersList() {
  const can = useCan()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState<OrderStatus | ''>('')
  const [from, setFrom] = useState(addDays(todayLocal(), -7))
  const [to, setTo] = useState(todayLocal())
  const [page, setPage] = useState(1)
  const [openId, setOpenId] = useState<string | null>(null)
  const [applied, setApplied] = useState({ search: '', status: '' as OrderStatus | '', from, to })

  const { data, error, loading, reload } = useAsync(() => {
    const p = new URLSearchParams({ page: String(page), from: applied.from, to: applied.to })
    if (applied.search) p.set('search', applied.search)
    if (applied.status) p.set('status', applied.status)
    return api<{ orders: OrderCard[]; total: number; pageSize: number }>(`/v1/admin/orders?${p}`)
  }, [page, applied])

  const apply = () => {
    setPage(1)
    setApplied({ search, status, from, to })
  }

  return (
    <div>
      <PageHeader
        title="Pedidos"
        subtitle="Busque por número, nome ou telefone."
        actions={can('orders.create') && <Link to="/admin/pedidos/novo" className="btn btn-primary btn-md"><Plus size={16} /> Pedido manual</Link>}
      />
      <form className="filters" onSubmit={(e) => { e.preventDefault(); apply() }}>
        <label className="search-inline">
          <Search size={16} />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Nº, nome ou telefone" />
        </label>
        <Select value={status} onChange={(e) => setStatus(e.target.value as OrderStatus | '')} aria-label="Status">
          <option value="">Todos os status</option>
          {ORDER_STATUSES.filter((s) => s !== 'DRAFT').map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
        </Select>
        <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="De" />
        <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="Até" />
        <Button type="submit" variant="secondary">Filtrar</Button>
      </form>

      {error ? <ErrorBlock error={error} onRetry={reload} /> : loading && !data ? <Spinner /> : !data?.orders.length ? (
        <Empty title="Nenhum pedido encontrado" />
      ) : (
        <>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr><th>Pedido</th><th>Data</th><th>Cliente</th><th>Status</th><th>Modalidade</th><th>Pagamento</th><th className="num">Total</th></tr>
              </thead>
              <tbody>
                {data.orders.map((o) => (
                  <tr key={o.id} onClick={() => setOpenId(o.id)} className="clickable" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && setOpenId(o.id)}>
                    <td><strong>{o.publicNumber}</strong></td>
                    <td>{dateTime(o.createdAt)}</td>
                    <td>{o.customerName}</td>
                    <td><span className={`badge status-${o.status.toLowerCase()}`}>{STATUS_LABEL[o.status]}</span></td>
                    <td>{o.fulfillment === 'DELIVERY' ? 'Entrega' : 'Retirada'}</td>
                    <td>{PAYMENT_METHOD_LABEL[o.paymentMethod]}{o.paymentStatus === 'PAID' ? ' · pago' : ''}</td>
                    <td className="num">{money(o.totalCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="pager">
            <span className="muted small">{data.total} pedido(s)</span>
            <Button variant="ghost" size="sm" disabled={page === 1} onClick={() => setPage(page - 1)}>Anterior</Button>
            <span className="small">Página {page}</span>
            <Button variant="ghost" size="sm" disabled={page * data.pageSize >= data.total} onClick={() => setPage(page + 1)}>Próxima</Button>
          </div>
        </>
      )}
      {openId && <OrderDrawer id={openId} onClose={() => setOpenId(null)} onChanged={reload} />}
    </div>
  )
}
