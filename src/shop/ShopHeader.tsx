import { ArrowLeft, UserRound } from 'lucide-react'
import { Link } from '../lib/router'
import { time } from '../lib/format'
import type { Storefront } from '../lib/types'

export function StoreStatusPill({ store }: { store: Storefront | null }) {
  if (!store) return null
  const { status, estimate } = store
  let title = 'Loja aberta'
  let detail = `Entrega em ${estimate.deliveryMin}–${estimate.deliveryMax} min`
  let tone = 'open'
  if (!status.open) {
    tone = 'closed'
    title = 'Loja fechada'
    detail = status.nextOpenAt ? `Abre ${nextOpenLabel(status.nextOpenAt, store.timezone)}` : 'Sem previsão de abertura'
  } else if (!status.accepting) {
    tone = 'paused'
    title = 'Pedidos pausados'
    detail = status.reason ?? 'Voltamos em instantes'
  }
  return (
    <div className={`store-status ${tone}`}>
      <span className="status-dot" aria-hidden />
      <div>
        <strong>{title}</strong>
        <small>{detail}</small>
      </div>
    </div>
  )
}

export function nextOpenLabel(iso: string, tz: string) {
  const d = new Date(iso)
  const today = new Date().toLocaleDateString('pt-BR', { timeZone: tz })
  const tomorrow = new Date(Date.now() + 86_400_000).toLocaleDateString('pt-BR', { timeZone: tz })
  const day = d.toLocaleDateString('pt-BR', { timeZone: tz })
  const prefix = day === today ? 'hoje' : day === tomorrow ? 'amanhã' : d.toLocaleDateString('pt-BR', { weekday: 'long', timeZone: tz })
  return `${prefix} às ${time(iso, tz)}`
}

export function ShopHeader({ store, back }: { store: Storefront | null; back?: { to: string; label: string } }) {
  return (
    <header className="topbar">
      <div className="brand-wrap">
        {back ? (
          <Link to={back.to} className="back-link">
            <ArrowLeft size={18} /> <span>{back.label}</span>
          </Link>
        ) : null}
        <Link to="/" className="brand" aria-label="Página inicial">
          {store?.logoUrl ? <img className="brand-logo" src={store.logoUrl} alt="" /> : <div className="brand-mark">寿</div>}
          <div>
            <strong>{store?.name ?? 'Carregando…'}</strong>
            <span>Delivery &amp; retirada</span>
          </div>
        </Link>
      </div>
      <StoreStatusPill store={store} />
      <div className="header-actions">
        <Link to="/conta" className="icon-button" aria-label="Minha conta">
          <UserRound size={20} />
        </Link>
      </div>
    </header>
  )
}
