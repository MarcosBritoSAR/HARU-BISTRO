import { Download, Info } from 'lucide-react'
import { useState } from 'react'
import { ErrorBlock, Input, Spinner, useAsync } from '../components/ui'
import { api } from '../lib/api'
import { addDays, money, todayLocal } from '../lib/format'
import { PageHeader } from './shared'

type Report = {
  period: { from: string; to: string; timezone: string }
  definitions: Record<string, string>
  summary: {
    totalOrders: number
    validOrders: number
    completedOrders: number
    cancelledOrders: number
    cancellationRate: number
    gross: number
    discounts: number
    deliveryFees: number
    productRevenue: number
    received: number
    ticket: number
    cmv: number
    margin: number
    avgCycleMinutes: number | null
    avgPrepMinutes: number | null
    lateOrders: number
    customers: number
    recurringCustomers: number
  }
  byDay: { date: string; orders: number; revenue: number }[]
  byHour: { hour: number; orders: number; revenue: number }[]
  byPaymentMethod: { key: string; label: string; orders: number; total: number }[]
  byFulfillment: { key: string; label: string; orders: number; total: number }[]
  cancellationsByReason: { reason: string; orders: number; total: number }[]
  paymentIssues: number
  products: { productId: number | null; name: string; quantity: number; revenue: number; cost: number | null; margin: number | null }[]
  categories: { name: string; quantity: number; revenue: number }[]
}

const PRESETS = [
  { label: 'Hoje', days: 0 },
  { label: '7 dias', days: 6 },
  { label: '30 dias', days: 29 },
]

export function Reports() {
  const [from, setFrom] = useState(addDays(todayLocal(), -13))
  const [to, setTo] = useState(todayLocal())
  const { data, error, loading, reload } = useAsync(() => api<Report>(`/v1/admin/reports/sales?from=${from}&to=${to}`), [from, to])

  return (
    <div>
      <PageHeader
        title="Relatórios"
        subtitle="Valores em BRL no fuso da loja. Passe o mouse em cada indicador para ver a definição."
        actions={<a className="btn btn-secondary btn-md" href={`/v1/admin/reports/orders.csv?from=${from}&to=${to}`}><Download size={16} /> Exportar CSV</a>}
      />
      <div className="filters">
        <div className="seg">
          {PRESETS.map((p) => {
            const f = addDays(todayLocal(), -p.days)
            return <button key={p.label} className={from === f && to === todayLocal() ? 'active' : ''} onClick={() => { setFrom(f); setTo(todayLocal()) }}>{p.label}</button>
          })}
        </div>
        <Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} aria-label="De" />
        <Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} aria-label="Até" />
        {loading && <span className="spinner spinner-sm" />}
      </div>
      {error ? <ErrorBlock error={error} onRetry={reload} /> : !data ? <Spinner /> : <ReportBody r={data} />}
    </div>
  )
}

function Kpi({ label, value, def, sub }: { label: string; value: string; def?: string; sub?: string }) {
  return (
    <div className="kpi" title={def}>
      <span>{label} {def && <Info size={12} aria-label={def} />}</span>
      <strong>{value}</strong>
      {sub && <small>{sub}</small>}
    </div>
  )
}

function ReportBody({ r }: { r: Report }) {
  const s = r.summary
  const d = r.definitions
  const pct = (n: number) => `${(n * 100).toFixed(1).replace('.', ',')}%`
  return (
    <>
      <div className="kpi-row">
        <Kpi label="Faturamento bruto" value={money(s.gross)} def={d.gross} />
        <Kpi label="Descontos" value={money(s.discounts)} def={d.discounts} />
        <Kpi label="Taxas de entrega" value={money(s.deliveryFees)} def={d.deliveryFees} />
        <Kpi label="Valor recebido" value={money(s.received)} def={d.received} sub={r.paymentIssues ? `${r.paymentIssues} estorno(s) pendente(s)` : undefined} />
        <Kpi label="CMV teórico" value={money(s.cmv)} def={d.cmv} sub={s.productRevenue ? `${pct(s.cmv / s.productRevenue)} da receita` : undefined} />
        <Kpi label="Margem de contribuição" value={money(s.margin)} def={d.margin} />
      </div>
      <div className="kpi-row">
        <Kpi label="Pedidos válidos" value={String(s.validOrders)} def={d.validOrders} sub={`${s.totalOrders} criados`} />
        <Kpi label="Ticket médio" value={money(s.ticket)} def={d.ticket} />
        <Kpi label="Cancelamentos" value={String(s.cancelledOrders)} sub={pct(s.cancellationRate)} />
        <Kpi label="Tempo de ciclo" value={s.avgCycleMinutes ? `${s.avgCycleMinutes} min` : '—'} def={d.cycle} sub={s.avgPrepMinutes ? `preparo ${s.avgPrepMinutes} min` : undefined} />
        <Kpi label="Entregas atrasadas" value={String(s.lateOrders)} sub={s.completedOrders ? pct(s.lateOrders / s.completedOrders) : undefined} />
        <Kpi label="Clientes" value={String(s.customers)} sub={`${s.recurringCustomers} recorrentes`} />
      </div>

      <div className="two-col even">
        <section className="card">
          <h3 className="card-title">Receita de produtos por dia</h3>
          <BarChart data={r.byDay.map((x) => ({ label: x.date.slice(8, 10) + '/' + x.date.slice(5, 7), value: x.revenue, extra: `${x.orders} pedido(s)` }))} format={money} />
        </section>
        <section className="card">
          <h3 className="card-title">Pedidos por hora do dia</h3>
          <BarChart data={r.byHour.filter((h) => h.hour >= 10 || h.orders > 0).map((x) => ({ label: `${x.hour}h`, value: x.orders, extra: money(x.revenue) }))} format={(n) => `${n} pedido(s)`} />
        </section>
      </div>

      <div className="two-col even">
        <section className="card">
          <h3 className="card-title">Por forma de pagamento</h3>
          <BreakdownTable rows={r.byPaymentMethod.map((x) => ({ label: x.label, orders: x.orders, total: x.total }))} />
          <h3 className="card-title mt">Por modalidade</h3>
          <BreakdownTable rows={r.byFulfillment.map((x) => ({ label: x.label, orders: x.orders, total: x.total }))} />
        </section>
        <section className="card">
          <h3 className="card-title">Cancelamentos por motivo</h3>
          <BreakdownTable rows={r.cancellationsByReason.map((x) => ({ label: x.reason, orders: x.orders, total: x.total }))} empty="Nenhum cancelamento no período." />
          <h3 className="card-title mt">Por categoria</h3>
          <table className="table compact">
            <tbody>{r.categories.map((c) => <tr key={c.name}><td>{c.name}</td><td className="num">{c.quantity} un.</td><td className="num">{money(c.revenue)}</td></tr>)}</tbody>
          </table>
        </section>
      </div>

      <section className="card">
        <h3 className="card-title">Ranking de produtos</h3>
        <div className="table-wrap flat">
          <table className="table compact">
            <thead><tr><th>#</th><th>Produto</th><th className="num">Quantidade</th><th className="num">Receita</th><th className="num">CMV</th><th className="num">Margem</th></tr></thead>
            <tbody>
              {r.products.map((p, i) => (
                <tr key={`${p.productId}-${p.name}`}>
                  <td>{i + 1}</td>
                  <td>{p.name}</td>
                  <td className="num">{p.quantity}</td>
                  <td className="num">{money(p.revenue)}</td>
                  <td className="num">{p.cost != null ? money(p.cost) : '—'}</td>
                  <td className="num">{p.margin != null ? `${money(p.margin)} (${Math.round((p.margin / p.revenue) * 100)}%)` : 'sem custo'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <details className="definitions">
        <summary>Definições dos indicadores</summary>
        <dl>{Object.entries(d).map(([k, v]) => <div key={k}><dd>{v}</dd></div>)}</dl>
      </details>
    </>
  )
}

function BreakdownTable({ rows, empty = 'Sem dados.' }: { rows: { label: string; orders: number; total: number }[]; empty?: string }) {
  const max = Math.max(1, ...rows.map((r) => r.total))
  if (!rows.length) return <p className="muted small">{empty}</p>
  return (
    <table className="table compact breakdown">
      <tbody>
        {rows.map((r) => (
          <tr key={r.label}>
            <td>{r.label}</td>
            <td className="bar-cell"><span style={{ width: `${(r.total / max) * 100}%` }} /></td>
            <td className="num">{r.orders}</td>
            <td className="num">{money(r.total)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** Gráfico de barras de série única, com tooltip por barra e alvo de hover maior que a marca. */
function BarChart({ data, format }: { data: { label: string; value: number; extra?: string }[]; format: (n: number) => string }) {
  const [hover, setHover] = useState<number | null>(null)
  const max = Math.max(1, ...data.map((d) => d.value))
  const step = Math.ceil(data.length / 10)
  return (
    <div className="barchart" role="img" aria-label={`Gráfico de barras: ${data.map((d) => `${d.label} ${format(d.value)}`).join('; ')}`}>
      <div className="barchart-plot">
        {[0.5, 1].map((g) => <div key={g} className="gridline" style={{ bottom: `${g * 100}%` }}><span>{format(Math.round(max * g))}</span></div>)}
        {data.map((d, i) => (
          <div key={d.label + i} className="bar-slot" onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} tabIndex={0}>
            <div className={`bar ${hover === i ? 'hover' : ''}`} style={{ height: `${(d.value / max) * 100}%` }} />
            {hover === i && (
              <div className="bar-tip">
                <strong>{d.label}</strong>
                <span>{format(d.value)}</span>
                {d.extra && <small>{d.extra}</small>}
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="barchart-axis">
        {data.map((d, i) => <span key={d.label + i}>{i % step === 0 ? d.label : ''}</span>)}
      </div>
    </div>
  )
}

