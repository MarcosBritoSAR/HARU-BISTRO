import {
  BarChart3,
  Boxes,
  ClipboardList,
  LayoutGrid,
  LogOut,
  Menu as MenuIcon,
  PauseCircle,
  PlayCircle,
  Plug,
  Receipt,
  ScrollText,
  Settings as SettingsIcon,
  Store,
  Ticket,
  UserCog,
  Users,
  UtensilsCrossed,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { ROLE_LABEL, type Permission } from '../../shared/domain'
import { Button, ErrorBlock, Field, Input, Modal, Spinner, toast, toastError } from '../components/ui'
import { api, ApiError } from '../lib/api'
import { Link, matchPath, navigate, useLocation } from '../lib/router'
import type { Me } from '../lib/types'
import { Audit } from './Audit'
import { CashRegister } from './Cash'
import { Coupons } from './Coupons'
import { Customers } from './Customers'
import { Integrations } from './Integrations'
import { Inventory } from './Inventory'
import { MenuManager } from './Menu'
import { NewOrder } from './NewOrder'
import { OrderBoard } from './OrderBoard'
import { OrdersList } from './Orders'
import { PrintTicket } from './PrintTicket'
import { Reports } from './Reports'
import { Settings } from './Settings'
import { MeContext } from './shared'
import { UsersPage } from './Users'

type NavItem = { to: string; label: string; icon: ReactNode; permission: Permission }
const NAV: NavItem[] = [
  { to: '/admin', label: 'Operação', icon: <LayoutGrid size={19} />, permission: 'orders.view' },
  { to: '/admin/pedidos', label: 'Pedidos', icon: <ClipboardList size={19} />, permission: 'orders.view' },
  { to: '/admin/cardapio', label: 'Cardápio', icon: <UtensilsCrossed size={19} />, permission: 'catalog.manage' },
  { to: '/admin/estoque', label: 'Estoque', icon: <Boxes size={19} />, permission: 'inventory.manage' },
  { to: '/admin/cupons', label: 'Cupons', icon: <Ticket size={19} />, permission: 'coupons.manage' },
  { to: '/admin/clientes', label: 'Clientes', icon: <Users size={19} />, permission: 'customers.view' },
  { to: '/admin/caixa', label: 'Caixa', icon: <Receipt size={19} />, permission: 'cash.manage' },
  { to: '/admin/relatorios', label: 'Relatórios', icon: <BarChart3 size={19} />, permission: 'reports.view' },
  { to: '/admin/configuracoes', label: 'Configurações', icon: <SettingsIcon size={19} />, permission: 'settings.manage' },
  { to: '/admin/usuarios', label: 'Usuários', icon: <UserCog size={19} />, permission: 'users.manage' },
  { to: '/admin/integracoes', label: 'Integrações', icon: <Plug size={19} />, permission: 'integrations.manage' },
  { to: '/admin/auditoria', label: 'Auditoria', icon: <ScrollText size={19} />, permission: 'audit.view' },
]

export function AdminApp() {
  const { path } = useLocation()
  const [me, setMe] = useState<Me | null>(null)
  const [state, setState] = useState<'loading' | 'login' | 'ready' | 'error'>('loading')
  const [error, setError] = useState<unknown>(null)

  const loadMe = useCallback(async () => {
    try {
      setMe(await api<Me>('/v1/admin/me'))
      setState('ready')
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setState('login')
      else {
        setError(e)
        setState('error')
      }
    }
  }, [])

  useEffect(() => {
    void loadMe()
  }, [loadMe])

  if (state === 'loading') return <div className="page-center"><Spinner /></div>
  if (state === 'error') return <div className="page-center"><ErrorBlock error={error} onRetry={loadMe} /></div>
  if (state === 'login' || !me) return <Login onDone={loadMe} />

  const print = matchPath('/admin/imprimir/:id', path)
  if (print) return <PrintTicket id={print.id} />

  return (
    <MeContext.Provider value={{ me, reloadMe: loadMe }}>
      <AdminLayout me={me} reloadMe={loadMe} onLogout={() => setState('login')}>
        <AdminRoutes path={path} me={me} />
      </AdminLayout>
    </MeContext.Provider>
  )
}

function AdminRoutes({ path, me }: { path: string; me: Me }) {
  const can = (p: Permission) => me.permissions.includes(p)
  const guard = (p: Permission, el: ReactNode) => (can(p) ? el : <ErrorBlock error={new Error('Você não tem permissão para acessar esta página.')} />)
  if (path === '/admin' || path === '/admin/') return <OrderBoard />
  if (path === '/admin/pedidos') return <OrdersList />
  if (path === '/admin/pedidos/novo') return guard('orders.create', <NewOrder />)
  if (path === '/admin/cardapio') return guard('catalog.manage', <MenuManager />)
  if (path === '/admin/estoque') return guard('inventory.manage', <Inventory />)
  if (path === '/admin/cupons') return guard('coupons.manage', <Coupons />)
  if (path === '/admin/clientes') return guard('customers.view', <Customers />)
  if (path === '/admin/caixa') return guard('cash.manage', <CashRegister />)
  if (path === '/admin/relatorios') return guard('reports.view', <Reports />)
  if (path === '/admin/configuracoes') return guard('settings.manage', <Settings />)
  if (path === '/admin/usuarios') return guard('users.manage', <UsersPage />)
  if (path === '/admin/integracoes') return guard('integrations.manage', <Integrations />)
  if (path === '/admin/auditoria') return guard('audit.view', <Audit />)
  return <ErrorBlock error={new Error('Página não encontrada.')} />
}

function AdminLayout({ me, reloadMe, onLogout, children }: { me: Me; reloadMe: () => void; onLogout: () => void; children: ReactNode }) {
  const { path } = useLocation()
  const [mobileNav, setMobileNav] = useState(false)
  const [pauseOpen, setPauseOpen] = useState(false)
  const items = NAV.filter((n) => me.permissions.includes(n.permission))
  const active = (to: string) => (to === '/admin' ? path === '/admin' || path === '/admin/' : path.startsWith(to))

  useEffect(() => setMobileNav(false), [path])
  useEffect(() => {
    const t = setInterval(reloadMe, 60_000)
    return () => clearInterval(t)
  }, [reloadMe])

  const logout = async () => {
    await api('/v1/admin/auth/logout', { body: {} }).catch(() => undefined)
    onLogout()
  }

  const { status } = me.store
  const storeLabel = !status.open ? 'Fechada' : me.store.paused ? 'Pausada' : 'Aberta'
  const storeTone = !status.open ? 'closed' : me.store.paused ? 'paused' : 'open'

  return (
    <div className={`admin ${mobileNav ? 'nav-open' : ''}`}>
      <aside className="admin-sidebar">
        <div className="admin-brand">
          <div className="brand-mark small">寿</div>
          <div>
            <strong>{me.store.name}</strong>
            <span>Painel</span>
          </div>
          <button className="icon-btn mobile-only" onClick={() => setMobileNav(false)} aria-label="Fechar menu"><X size={18} /></button>
        </div>
        <nav>
          {items.map((n) => (
            <Link key={n.to} to={n.to} className={active(n.to) ? 'active' : ''}>
              {n.icon}
              <span>{n.label}</span>
            </Link>
          ))}
        </nav>
        <div className="admin-user">
          <div className="avatar">{me.user.name.split(' ').map((p) => p[0]).slice(0, 2).join('')}</div>
          <div>
            <strong>{me.user.name}</strong>
            <span>{ROLE_LABEL[me.user.role]}</span>
          </div>
          <button className="icon-btn" onClick={logout} aria-label="Sair" title="Sair"><LogOut size={17} /></button>
        </div>
      </aside>
      <div className="admin-main">
        <header className="admin-topbar">
          <button className="icon-btn mobile-only" onClick={() => setMobileNav(true)} aria-label="Abrir menu"><MenuIcon size={20} /></button>
          <div className="grow" />
          <a href="/" target="_blank" rel="noreferrer" className="btn btn-ghost btn-sm"><Store size={15} /> Ver loja</a>
          {me.permissions.includes('store.pause') ? (
            <button className={`store-chip ${storeTone}`} onClick={() => setPauseOpen(true)}>
              <i /> Loja {storeLabel}
              {me.store.extraMinutes > 0 && <small>+{me.store.extraMinutes} min</small>}
              {me.store.paused ? <PlayCircle size={15} /> : <PauseCircle size={15} />}
            </button>
          ) : (
            <span className={`store-chip ${storeTone}`}><i /> Loja {storeLabel}</span>
          )}
        </header>
        <div className="admin-content">{children}</div>
      </div>
      {mobileNav && <div className="admin-scrim" onClick={() => setMobileNav(false)} />}
      {pauseOpen && <PauseModal me={me} onClose={() => setPauseOpen(false)} onSaved={reloadMe} />}
    </div>
  )
}

function PauseModal({ me, onClose, onSaved }: { me: Me; onClose: () => void; onSaved: () => void }) {
  const [reason, setReason] = useState(me.store.pauseReason ?? '')
  const [extra, setExtra] = useState(me.store.extraMinutes)
  const [busy, setBusy] = useState(false)
  const save = async (paused: boolean) => {
    setBusy(true)
    try {
      await api('/v1/admin/store/pause', { body: { paused, reason: reason || null, extraMinutes: extra } })
      toast(paused ? 'Novos pedidos pausados.' : 'Loja recebendo pedidos.')
      onSaved()
      onClose()
    } catch (e) {
      toastError(e)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title="Capacidade da loja" onClose={onClose} size="sm">
      <p className="muted">
        {me.store.status.open ? 'A loja está dentro do horário de funcionamento.' : 'A loja está fora do horário — clientes não conseguem finalizar pedidos.'}
      </p>
      <Field label="Tempo adicional na promessa (picos)" hint="Somado ao tempo de preparo informado ao cliente.">
        <div className="chip-row">
          {[0, 10, 20, 30, 45].map((m) => (
            <button key={m} type="button" className={`chip ${extra === m ? 'active' : ''}`} onClick={() => setExtra(m)}>
              {m === 0 ? 'Normal' : `+${m} min`}
            </button>
          ))}
        </div>
      </Field>
      <Field label="Mensagem para o cliente ao pausar (opcional)">
        <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={160} placeholder="Ex.: Voltamos em 20 minutos" />
      </Field>
      <div className="row end">
        {me.store.paused ? (
          <Button variant="success" loading={busy} onClick={() => save(false)}><PlayCircle size={16} /> Retomar pedidos</Button>
        ) : (
          <>
            <Button variant="secondary" loading={busy} onClick={() => save(false)}>Salvar tempo adicional</Button>
            <Button variant="danger" loading={busy} onClick={() => save(true)}><PauseCircle size={16} /> Pausar novos pedidos</Button>
          </>
        )}
      </div>
    </Modal>
  )
}

function Login({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = async () => {
    setBusy(true)
    setError(null)
    try {
      await api('/v1/admin/auth/login', { body: { email, password } })
      onDone()
      if (!location.pathname.startsWith('/admin')) navigate('/admin')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha no login.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="login-page">
      <form className="login-box" onSubmit={(e) => { e.preventDefault(); void submit() }}>
        <div className="brand-mark">寿</div>
        <h1>Área da equipe</h1>
        <p className="muted">Entre com seu e-mail e senha.</p>
        <Field label="E-mail">
          <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" autoFocus required />
        </Field>
        <Field label="Senha">
          <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
        </Field>
        {error && <p className="form-error" role="alert">{error}</p>}
        <Button type="submit" size="lg" className="full" loading={busy}>Entrar</Button>
        <Link to="/" className="muted small">← Voltar à loja</Link>
      </form>
    </div>
  )
}
