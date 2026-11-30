import { Download, LogOut, MapPin, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { STATUS_LABEL, type OrderStatus } from '../../shared/domain'
import { Button, confirmDialog, Empty, Field, Input, Spinner, Toggle, toast, toastError } from '../components/ui'
import { api } from '../lib/api'
import { dateTime, formatPhone, money } from '../lib/format'
import { Link, navigate, useLocation } from '../lib/router'
import type { Address } from '../lib/types'
import { ShopHeader } from './ShopHeader'
import { useStorefront } from './useStore'

type Me = {
  customer: { id: number; name: string; phone: string; email: string | null; marketingConsent: boolean } | null
  addresses?: (Address & { id: number })[]
}
type MyOrder = { id: string; publicNumber: string; trackingToken: string; status: OrderStatus; totalCents: number; createdAt: string; summary: string }

export function Account() {
  const { store } = useStorefront()
  const [me, setMe] = useState<Me | null>(null)
  const load = () => api<Me>('/v1/me').then(setMe).catch(() => setMe({ customer: null }))
  useEffect(() => {
    void load()
  }, [])

  return (
    <div className="app-shell">
      <ShopHeader store={store} back={{ to: '/', label: 'Cardápio' }} />
      <main className="narrow">
        <h1 className="page-title">Minha conta</h1>
        {!me ? <Spinner /> : me.customer ? <Profile me={me} reload={load} /> : <OtpLogin onDone={load} />}
      </main>
    </div>
  )
}

function OtpLogin({ onDone }: { onDone: () => void }) {
  const { query } = useLocation()
  const [phone, setPhone] = useState('')
  const [name, setName] = useState('')
  const [code, setCode] = useState('')
  const [step, setStep] = useState<'phone' | 'code'>('phone')
  const [devCode, setDevCode] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const request = async () => {
    setBusy(true)
    try {
      const res = await api<{ devCode?: string }>('/v1/auth/otp/request', { body: { phone } })
      setDevCode(res.devCode ?? null)
      setStep('code')
      toast('Enviamos um código de 6 dígitos.')
    } catch (e) {
      toastError(e)
    } finally {
      setBusy(false)
    }
  }
  const verify = async () => {
    setBusy(true)
    try {
      await api('/v1/auth/otp/verify', { body: { phone, code, name: name || undefined } })
      toast('Pronto, você entrou!')
      if (query.get('voltar') === 'checkout') navigate('/checkout', { replace: true })
      else onDone()
    } catch (e) {
      toastError(e)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card login-card">
      <h2 className="card-title">Entrar com seu celular</h2>
      <p className="muted">Sem senha: enviamos um código de uso único. Você não precisa de conta para pedir.</p>
      {step === 'phone' ? (
        <form onSubmit={(e) => { e.preventDefault(); void request() }}>
          <Field label="Celular com DDD">
            <Input value={phone} onChange={(e) => setPhone(formatPhone(e.target.value))} inputMode="tel" autoComplete="tel" placeholder="(11) 99999-9999" autoFocus />
          </Field>
          <Field label="Seu nome (se for o primeiro acesso)">
            <Input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" maxLength={80} />
          </Field>
          <Button type="submit" size="lg" className="full" loading={busy} disabled={phone.replace(/\D/g, '').length < 10}>Receber código</Button>
        </form>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); void verify() }}>
          <Field label="Código recebido" hint={`Enviado para ${phone}. Válido por 10 minutos.`}>
            <Input value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" placeholder="000000" autoFocus />
          </Field>
          {devCode && (
            <p className="sandbox">
              <strong>Homologação:</strong> sem provedor de SMS/WhatsApp configurado, o código é <code>{devCode}</code>.
            </p>
          )}
          <Button type="submit" size="lg" className="full" loading={busy} disabled={code.length !== 6}>Entrar</Button>
          <button type="button" className="link-btn small" onClick={() => setStep('phone')}>Trocar número</button>
        </form>
      )}
    </section>
  )
}

function Profile({ me, reload }: { me: Me; reload: () => void }) {
  const c = me.customer!
  const [name, setName] = useState(c.name)
  const [email, setEmail] = useState(c.email ?? '')
  const [orders, setOrders] = useState<MyOrder[] | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    api<MyOrder[]>('/v1/me/orders').then(setOrders).catch(() => setOrders([]))
  }, [])

  const save = async (patch: Record<string, unknown>) => {
    setSaving(true)
    try {
      await api('/v1/me', { method: 'PATCH', body: patch })
      toast('Dados atualizados.')
      reload()
    } catch (e) {
      toastError(e)
    } finally {
      setSaving(false)
    }
  }

  const logout = async () => {
    await api('/v1/auth/logout', { body: {} })
    reload()
  }

  const exportData = async () => {
    const data = await api('/v1/me/export')
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = 'meus-dados.json'
    a.click()
  }

  const deleteAccount = async () => {
    const ok = await confirmDialog({
      title: 'Excluir minha conta?',
      message: 'Seus dados pessoais serão anonimizados. Registros fiscais e financeiros dos pedidos são mantidos pelo prazo legal, sem identificar você. Esta ação não pode ser desfeita.',
      confirmLabel: 'Excluir conta',
      danger: true,
    })
    if (ok === null) return
    try {
      await api('/v1/me', { method: 'DELETE' })
      toast('Conta excluída.')
      reload()
    } catch (e) {
      toastError(e)
    }
  }

  return (
    <>
      <section className="card">
        <div className="card-head">
          <h2 className="card-title">Seus dados</h2>
          <Button variant="ghost" size="sm" onClick={logout}><LogOut size={15} /> Sair</Button>
        </div>
        <div className="grid-2">
          <Field label="Nome"><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} /></Field>
          <Field label="E-mail"><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={120} /></Field>
        </div>
        <p className="muted small">Celular: {formatPhone(c.phone)}</p>
        <Button variant="secondary" loading={saving} onClick={() => save({ name, email })}>Salvar</Button>
        <hr />
        <Toggle
          checked={c.marketingConsent}
          onChange={(v) => save({ marketingConsent: v })}
          label="Receber promoções pelo WhatsApp"
          description="Mensagens sobre seus pedidos continuam sendo enviadas independentemente desta opção."
        />
      </section>

      <section className="card">
        <h2 className="card-title">Meus pedidos</h2>
        {!orders ? (
          <Spinner />
        ) : orders.length === 0 ? (
          <Empty title="Nenhum pedido ainda"><Link to="/">Ver cardápio</Link></Empty>
        ) : (
          <ul className="order-history">
            {orders.map((o) => (
              <li key={o.id}>
                <Link to={`/pedido/${o.trackingToken}`}>
                  <div>
                    <strong>{o.publicNumber}</strong> <span className={`badge status-${o.status.toLowerCase()}`}>{STATUS_LABEL[o.status]}</span>
                    <small>{o.summary}</small>
                  </div>
                  <div className="right">
                    <strong>{money(o.totalCents)}</strong>
                    <small>{dateTime(o.createdAt)}</small>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card">
        <h2 className="card-title">Endereços salvos</h2>
        {!me.addresses?.length ? (
          <p className="muted">Os endereços usados no checkout podem ser salvos aqui.</p>
        ) : (
          <ul className="address-list">
            {me.addresses.map((a) => (
              <li key={a.id}>
                <MapPin size={16} />
                <span>
                  {a.street}, {a.number}
                  {a.complement ? ` — ${a.complement}` : ''} · {a.district}, {a.city}/{a.state} · {a.zip}
                </span>
                <button
                  className="icon-btn"
                  aria-label="Remover endereço"
                  onClick={async () => {
                    await api(`/v1/me/addresses/${a.id}`, { method: 'DELETE' })
                    reload()
                  }}
                >
                  <Trash2 size={15} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card">
        <h2 className="card-title">Privacidade</h2>
        <p className="muted small">Você pode baixar uma cópia dos seus dados ou solicitar a exclusão da conta a qualquer momento.</p>
        <div className="row">
          <Button variant="secondary" onClick={exportData}><Download size={15} /> Baixar meus dados</Button>
          <Button variant="ghost" className="danger-text" onClick={deleteAccount}><Trash2 size={15} /> Excluir conta</Button>
        </div>
      </section>
    </>
  )
}
