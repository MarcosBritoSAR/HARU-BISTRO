import { Search, UserX } from 'lucide-react'
import { useState } from 'react'
import { STATUS_LABEL, type OrderStatus } from '../../shared/domain'
import { Button, confirmDialog, Drawer, Empty, ErrorBlock, Field, Spinner, Textarea, toast, toastError, useAsync } from '../components/ui'
import { api } from '../lib/api'
import { dateTime, formatPhone, money } from '../lib/format'
import { PageHeader, useCan } from './shared'

type Row = { id: number; name: string; phone: string; email: string | null; marketingConsent: boolean; anonymized: boolean; orders: number; spentCents: number; lastOrderAt: string | null }
type Detail = {
  id: number
  name: string
  phone: string
  email: string | null
  notes: string | null
  marketingConsent: boolean
  anonymized: boolean
  createdAt: string
  addresses: { id: number; street: string; number: string; complement: string | null; district: string; city: string }[]
  consents: { type: string; granted: number; textVersion: string; source: string; createdAt: string }[]
  orders: { id: string; publicNumber: string; status: OrderStatus; totalCents: number; createdAt: string }[]
}

export function Customers() {
  const [search, setSearch] = useState('')
  const [applied, setApplied] = useState('')
  const [openId, setOpenId] = useState<number | null>(null)
  const { data, error, reload } = useAsync(() => api<Row[]>(`/v1/admin/customers${applied ? `?search=${encodeURIComponent(applied)}` : ''}`), [applied])
  return (
    <div>
      <PageHeader title="Clientes" subtitle="Acesso registrado em auditoria. Exiba apenas o necessário para o atendimento." />
      <form className="filters" onSubmit={(e) => { e.preventDefault(); setApplied(search) }}>
        <label className="search-inline"><Search size={16} /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Nome ou telefone" /></label>
        <Button type="submit" variant="secondary">Buscar</Button>
      </form>
      {error ? <ErrorBlock error={error} onRetry={reload} /> : !data ? <Spinner /> : !data.length ? <Empty title="Nenhum cliente encontrado" /> : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Cliente</th><th>Telefone</th><th className="num">Pedidos</th><th className="num">Total gasto</th><th>Último pedido</th><th>Marketing</th></tr></thead>
            <tbody>
              {data.map((c) => (
                <tr key={c.id} className={`clickable ${c.anonymized ? 'muted' : ''}`} onClick={() => setOpenId(c.id)} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && setOpenId(c.id)}>
                  <td><strong>{c.name}</strong></td>
                  <td>{c.phone.startsWith('+') ? formatPhone(c.phone) : c.phone}</td>
                  <td className="num">{c.orders}</td>
                  <td className="num">{money(c.spentCents)}</td>
                  <td>{c.lastOrderAt ? dateTime(c.lastOrderAt) : '—'}</td>
                  <td>{c.marketingConsent ? <span className="badge ok">Aceito</span> : <span className="badge">Não</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {openId && <CustomerDrawer id={openId} onClose={() => setOpenId(null)} onChanged={reload} />}
    </div>
  )
}

function CustomerDrawer({ id, onClose, onChanged }: { id: number; onClose: () => void; onChanged: () => void }) {
  const can = useCan()
  const { data, error, reload } = useAsync(() => api<Detail>(`/v1/admin/customers/${id}`), [id])
  const [notes, setNotes] = useState<string | null>(null)
  const saveNotes = async () => {
    try {
      await api(`/v1/admin/customers/${id}`, { method: 'PATCH', body: { notes } })
      toast('Anotação salva.')
      void reload(true)
    } catch (e) {
      toastError(e)
    }
  }
  const anonymize = async () => {
    const ok = await confirmDialog({ title: 'Anonimizar cliente?', message: 'Nome, telefone, e-mail e endereços serão removidos. Pedidos permanecem para fins fiscais, sem identificação. Irreversível.', danger: true, confirmLabel: 'Anonimizar' })
    if (ok === null) return
    try {
      await api(`/v1/admin/customers/${id}/anonymize`, { body: {} })
      toast('Cliente anonimizado.')
      onChanged()
      onClose()
    } catch (e) {
      toastError(e)
    }
  }
  return (
    <Drawer title={data?.name ?? 'Cliente'} onClose={onClose}>
      {error ? <ErrorBlock error={error} /> : !data ? <Spinner /> : (
        <div className="order-detail">
          <dl className="details">
            <dt>Telefone</dt><dd>{data.phone.startsWith('+') ? formatPhone(data.phone) : data.phone}</dd>
            <dt>E-mail</dt><dd>{data.email ?? '—'}</dd>
            <dt>Cliente desde</dt><dd>{dateTime(data.createdAt)}</dd>
            <dt>Marketing</dt><dd>{data.marketingConsent ? 'Consentiu' : 'Não consentiu'}</dd>
          </dl>
          <Field label="Anotações de atendimento">
            <Textarea rows={3} value={notes ?? data.notes ?? ''} onChange={(e) => setNotes(e.target.value)} maxLength={1000} placeholder="Ex.: prefere sem cebolinha; portaria fecha às 23h" />
          </Field>
          {notes !== null && <Button size="sm" variant="secondary" onClick={saveNotes}>Salvar anotação</Button>}

          <h3 className="section-title">Pedidos</h3>
          <ul className="simple-list">
            {data.orders.map((o) => (
              <li key={o.id}><strong>{o.publicNumber}</strong> <span className={`badge status-${o.status.toLowerCase()}`}>{STATUS_LABEL[o.status]}</span> <span className="muted">{dateTime(o.createdAt)}</span> <b>{money(o.totalCents)}</b></li>
            ))}
            {!data.orders.length && <li className="muted">Nenhum pedido.</li>}
          </ul>
          <h3 className="section-title">Endereços</h3>
          <ul className="simple-list">
            {data.addresses.map((a) => <li key={a.id}>{a.street}, {a.number} {a.complement} · {a.district}, {a.city}</li>)}
            {!data.addresses.length && <li className="muted">Nenhum endereço salvo.</li>}
          </ul>
          <h3 className="section-title">Histórico de consentimentos</h3>
          <ul className="simple-list small">
            {data.consents.map((c, i) => (
              <li key={i}>{c.type === 'MARKETING' ? 'Marketing' : 'Transacional'}: <strong>{c.granted ? 'concedido' : 'retirado'}</strong> · texto {c.textVersion} · via {c.source} · {dateTime(c.createdAt)}</li>
            ))}
          </ul>
          {can('customers.manage') && !data.anonymized && (
            <Button variant="ghost" className="danger-text" onClick={anonymize}><UserX size={15} /> Anonimizar (LGPD)</Button>
          )}
        </div>
      )}
    </Drawer>
  )
}
