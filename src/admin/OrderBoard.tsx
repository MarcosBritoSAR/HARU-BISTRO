import { AlertTriangle, Bike, Plus, Search, ShoppingBag, Store, Volume2, VolumeX } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { PAYMENT_METHOD_LABEL, type OrderStatus } from '../../shared/domain'
import { Spinner } from '../components/ui'
import { api } from '../lib/api'
import { ago, money, minutesUntil } from '../lib/format'
import { Link } from '../lib/router'
import type { OrderCard } from '../lib/types'
import { DispatchModal, OrderDrawer } from './OrderDrawer'
import { beep, nextActions, runAction, useCan, useLive, type OrderAction } from './shared'

const COLUMNS: { key: string; title: string; statuses: OrderStatus[]; tone: string }[] = [
  { key: 'new', title: 'Novo', statuses: ['PENDING_ACCEPTANCE', 'PENDING_PAYMENT'], tone: 'new' },
  { key: 'confirmed', title: 'Confirmado', statuses: ['CONFIRMED'], tone: 'confirmed' },
  { key: 'prep', title: 'Em preparo', statuses: ['IN_PREPARATION'], tone: 'prep' },
  { key: 'ready', title: 'Pronto', statuses: ['READY'], tone: 'ready' },
  { key: 'out', title: 'Em entrega / Retirada', statuses: ['OUT_FOR_DELIVERY', 'READY_FOR_PICKUP'], tone: 'out' },
  { key: 'problem', title: 'Problema', statuses: ['PROBLEM'], tone: 'problem' },
  { key: 'done', title: 'Concluído (6h)', statuses: ['COMPLETED', 'CANCELLED', 'REFUSED'], tone: 'done' },
]

type Today = { summary: { validOrders: number; productRevenue: number; cancelledOrders: number; avgCycleMinutes: number | null }; lowStock: number }

export function OrderBoard() {
  const can = useCan()
  const [orders, setOrders] = useState<OrderCard[] | null>(null)
  const [today, setToday] = useState<Today | null>(null)
  const [filter, setFilter] = useState<'ALL' | 'DELIVERY' | 'PICKUP'>('ALL')
  const [search, setSearch] = useState('')
  const [openId, setOpenId] = useState<string | null>(null)
  const [dispatch, setDispatch] = useState<OrderCard | null>(null)
  const [sound, setSound] = useState(() => localStorage.getItem('haru.sound') !== 'off')
  const [now, setNow] = useState(Date.now())
  const known = useRef<Set<string> | null>(null)

  const load = useCallback(async () => {
    const [data, t] = await Promise.all([
      api<{ orders: OrderCard[] }>('/v1/admin/orders?scope=board'),
      api<Today>('/v1/admin/reports/today').catch(() => null),
    ])
    // Alerta de novo pedido aguardando aceite.
    const pending = data.orders.filter((o) => o.status === 'PENDING_ACCEPTANCE').map((o) => o.id)
    if (known.current && pending.some((id) => !known.current!.has(id)) && localStorage.getItem('haru.sound') !== 'off') beep()
    known.current = new Set(pending)
    setOrders(data.orders)
    if (t) setToday(t)
  }, [])

  useEffect(() => {
    void load()
    const clock = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(clock)
  }, [load])
  useLive(() => void load())

  // Título da aba com contador de pedidos novos.
  const pendingCount = orders?.filter((o) => o.status === 'PENDING_ACCEPTANCE').length ?? 0
  useEffect(() => {
    document.title = pendingCount ? `(${pendingCount}) Novos pedidos — Painel` : 'Painel — Operação'
    return () => {
      document.title = 'Haru Bistrô'
    }
  }, [pendingCount])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return (orders ?? []).filter(
      (o) => (filter === 'ALL' || o.fulfillment === filter) && (!q || o.publicNumber.toLowerCase().includes(q) || o.customerName.toLowerCase().includes(q)),
    )
  }, [orders, filter, search])

  const toggleSound = () => {
    const next = !sound
    setSound(next)
    localStorage.setItem('haru.sound', next ? 'on' : 'off')
    if (next) beep()
  }

  const act = async (order: OrderCard, action: OrderAction) => {
    if (action.needsCourier) return setDispatch(order)
    if (await runAction(order.id, action, order.version)) void load()
  }

  if (!orders) return <Spinner label="Carregando pedidos…" />

  const count = (f: 'ALL' | 'DELIVERY' | 'PICKUP') => orders.filter((o) => (f === 'ALL' || o.fulfillment === f) && !['COMPLETED', 'CANCELLED', 'REFUSED'].includes(o.status)).length

  return (
    <div className="board-page">
      <div className="page-header">
        <div>
          <h1>Operação</h1>
          <p className="muted">Pedidos em tempo real, ordenados pelo prazo prometido.</p>
        </div>
        <div className="page-actions">
          <button className="icon-btn bordered" onClick={toggleSound} aria-label={sound ? 'Desativar som' : 'Ativar som'} title="Alerta sonoro de novos pedidos">
            {sound ? <Volume2 size={18} /> : <VolumeX size={18} />}
          </button>
          {can('orders.create') && (
            <Link to="/admin/pedidos/novo" className="btn btn-primary btn-md"><Plus size={16} /> Pedido manual</Link>
          )}
        </div>
      </div>

      {today && (
        <div className="kpi-row compact">
          <div className="kpi"><span>Pedidos hoje</span><strong>{today.summary.validOrders}</strong></div>
          <div className="kpi"><span>Receita de produtos hoje</span><strong>{money(today.summary.productRevenue)}</strong></div>
          <div className="kpi"><span>Em andamento</span><strong>{count('ALL')}</strong></div>
          <div className="kpi"><span>Tempo médio de ciclo</span><strong>{today.summary.avgCycleMinutes ? `${today.summary.avgCycleMinutes} min` : '—'}</strong></div>
          {today.lowStock > 0 && can('inventory.manage') && (
            <Link to="/admin/estoque" className="kpi warn"><span>Estoque baixo</span><strong>{today.lowStock} insumo(s)</strong></Link>
          )}
        </div>
      )}

      <div className="board-toolbar">
        <div className="seg">
          {(['ALL', 'DELIVERY', 'PICKUP'] as const).map((f) => (
            <button key={f} className={filter === f ? 'active' : ''} onClick={() => setFilter(f)}>
              {f === 'ALL' ? 'Todos' : f === 'DELIVERY' ? 'Entrega' : 'Retirada'} <span>{count(f)}</span>
            </button>
          ))}
        </div>
        <label className="search-inline">
          <Search size={16} />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar nº ou cliente" aria-label="Buscar pedido" />
        </label>
      </div>

      <div className="kanban">
        {COLUMNS.map((col) => {
          const list = filtered
            .filter((o) => col.statuses.includes(o.status))
            .sort((a, b) =>
              col.key === 'done' ? b.updatedAt.localeCompare(a.updatedAt) : (a.promisedAt ?? a.createdAt).localeCompare(b.promisedAt ?? b.createdAt),
            )
          if (col.key === 'problem' && !list.length) return null
          return (
            <section key={col.key} className={`kanban-column tone-${col.tone}`} aria-label={col.title}>
              <header>
                <div><span className="column-dot" /><strong>{col.title}</strong></div>
                <b>{list.length}</b>
              </header>
              <div className="kanban-cards">
                {list.length === 0 && <p className="kanban-empty">Nenhum pedido</p>}
                {list.map((o) => (
                  <BoardCard key={o.id} order={o} now={now} onOpen={() => setOpenId(o.id)} onAction={(a) => act(o, a)} />
                ))}
              </div>
            </section>
          )
        })}
      </div>

      {openId && <OrderDrawer id={openId} onClose={() => setOpenId(null)} onChanged={load} />}
      {dispatch && <DispatchModal order={dispatch} onClose={() => setDispatch(null)} onDone={load} />}
    </div>
  )
}

function BoardCard({ order, now, onOpen, onAction }: { order: OrderCard; now: number; onOpen: () => void; onAction: (a: OrderAction) => void }) {
  const can = useCan()
  const final = ['COMPLETED', 'CANCELLED', 'REFUSED'].includes(order.status)
  const remaining = minutesUntil(order.promisedAt, now)
  let urgency = ''
  let urgencyText = ''
  if (!final && remaining !== null && order.status !== 'PENDING_PAYMENT') {
    if (remaining < 0) {
      urgency = 'late'
      urgencyText = `Atrasado ${-remaining} min`
    } else if (remaining <= 10) {
      urgency = 'soon'
      urgencyText = `Faltam ${remaining} min`
    } else urgencyText = `Faltam ${remaining} min`
  }
  const actions = nextActions(order.status, order.fulfillment).filter((a) => can(a.permission))
  const primary = actions[0]
  const allergens = [...new Set(order.items.flatMap((i) => i.allergens))]
  const hasNotes = order.notes || order.items.some((i) => i.notes)
  const readyCount = order.items.filter((i) => i.ready).length

  return (
    <article className={`order-card ${urgency} ${final ? 'final' : ''} ${order.status === 'PENDING_PAYMENT' ? 'awaiting' : ''}`}>
      <button className="order-card-body" onClick={onOpen} aria-label={`Abrir pedido ${order.publicNumber}`}>
        <div className="order-card-top">
          <strong>{order.publicNumber}</strong>
          <span>{ago(order.createdAt, now)}</span>
        </div>
        <h3>{order.customerName}</h3>
        <ul className="card-items">
          {order.items.slice(0, 4).map((i) => (
            <li key={i.id} className={i.ready ? 'ready' : ''}>
              {i.quantity}x {i.name}
              {i.options.length > 0 && <small> · {i.options.join(', ')}</small>}
            </li>
          ))}
          {order.items.length > 4 && <li className="muted">+{order.items.length - 4} itens</li>}
        </ul>
        {(hasNotes || allergens.length > 0) && (
          <div className="card-alerts">
            {hasNotes && <span className="alert-chip">Observação</span>}
            {allergens.includes('Crustáceos') && <span className="alert-chip">Crustáceos</span>}
          </div>
        )}
        {order.status === 'PENDING_PAYMENT' && <p className="card-status-note">Aguardando pagamento ({PAYMENT_METHOD_LABEL[order.paymentMethod]})</p>}
        {order.status === 'PROBLEM' && order.problemReason && <p className="card-status-note danger"><AlertTriangle size={12} /> {order.problemReason}</p>}
        {order.status === 'IN_PREPARATION' && order.items.length > 1 && <p className="card-status-note">{readyCount}/{order.items.length} itens prontos</p>}
        <div className="order-meta">
          <span>
            {order.fulfillment === 'DELIVERY' ? <Bike size={13} /> : <Store size={13} />}
            {order.fulfillment === 'DELIVERY' ? order.district ?? 'Entrega' : 'Retirada'}
          </span>
          <span className={order.paymentStatus === 'PAID' ? 'paid' : ''}>
            {order.paymentStatus === 'PAID' ? 'Pago' : PAYMENT_METHOD_LABEL[order.paymentMethod]}
          </span>
          <b>{money(order.totalCents)}</b>
        </div>
        {urgencyText && <div className={`deadline ${urgency}`}>{urgencyText}</div>}
        {final && <div className="deadline">{order.status === 'COMPLETED' ? 'Concluído' : order.status === 'CANCELLED' ? 'Cancelado' : 'Recusado'}</div>}
      </button>
      {primary && (
        <div className="card-actions">
          <button className={`card-btn ${primary.tone}`} onClick={() => onAction(primary)}>
            {primary.needsCourier ? <Bike size={14} /> : primary.to === 'CONFIRMED' ? <ShoppingBag size={14} /> : null}
            {primary.label}
          </button>
          {actions[1] && actions[1].tone === 'danger' && (
            <button className="card-btn ghost" onClick={() => onAction(actions[1])}>{actions[1].label}</button>
          )}
        </div>
      )}
    </article>
  )
}

