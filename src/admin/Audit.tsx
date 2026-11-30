import { useState } from 'react'
import { Button, ErrorBlock, Modal, Select, Spinner, useAsync } from '../components/ui'
import { api } from '../lib/api'
import { dateTime } from '../lib/format'
import { PageHeader } from './shared'

type Log = { id: number; actorType: string; actorName: string | null; action: string; entity: string; entityId: string | null; before: string | null; after: string | null; ip: string | null; createdAt: string }

const ENTITIES = ['order', 'product', 'category', 'inventory_item', 'coupon', 'delivery_zone', 'store', 'user', 'customer', 'cash_session', 'payment', 'report']

export function Audit() {
  const [entity, setEntity] = useState('')
  const [page, setPage] = useState(1)
  const [open, setOpen] = useState<Log | null>(null)
  const { data, error, reload } = useAsync(() => api<Log[]>(`/v1/admin/audit?page=${page}${entity ? `&entity=${entity}` : ''}`), [entity, page])
  return (
    <div>
      <PageHeader title="Auditoria" subtitle="Registro imutável de ações administrativas, pagamentos, cancelamentos, estoque e preços." />
      <div className="filters">
        <Select value={entity} onChange={(e) => { setEntity(e.target.value); setPage(1) }} aria-label="Entidade">
          <option value="">Todas as entidades</option>
          {ENTITIES.map((e) => <option key={e} value={e}>{e}</option>)}
        </Select>
      </div>
      {error ? <ErrorBlock error={error} onRetry={reload} /> : !data ? <Spinner /> : (
        <>
          <div className="table-wrap">
            <table className="table compact">
              <thead><tr><th>Quando</th><th>Quem</th><th>Ação</th><th>Entidade</th><th>IP</th><th></th></tr></thead>
              <tbody>
                {data.map((l) => (
                  <tr key={l.id}>
                    <td>{dateTime(l.createdAt)}</td>
                    <td>{l.actorName} <small className="muted">({l.actorType})</small></td>
                    <td className="mono">{l.action}</td>
                    <td>{l.entity} {l.entityId && <small className="muted mono">#{l.entityId.slice(0, 12)}</small>}</td>
                    <td className="small">{l.ip}</td>
                    <td>{(l.before || l.after) && <Button size="sm" variant="ghost" onClick={() => setOpen(l)}>Detalhes</Button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="pager">
            <Button variant="ghost" size="sm" disabled={page === 1} onClick={() => setPage(page - 1)}>Anterior</Button>
            <span className="small">Página {page}</span>
            <Button variant="ghost" size="sm" disabled={data.length < 100} onClick={() => setPage(page + 1)}>Próxima</Button>
          </div>
        </>
      )}
      {open && (
        <Modal title={open.action} onClose={() => setOpen(null)} size="lg">
          <div className="two-col even">
            <div><h3 className="section-title">Antes</h3><pre className="json">{pretty(open.before)}</pre></div>
            <div><h3 className="section-title">Depois</h3><pre className="json">{pretty(open.after)}</pre></div>
          </div>
        </Modal>
      )}
    </div>
  )
}

const pretty = (s: string | null) => {
  if (!s) return '—'
  try {
    return JSON.stringify(JSON.parse(s), null, 2)
  } catch {
    return s
  }
}
