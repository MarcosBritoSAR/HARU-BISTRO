import { AlertTriangle, Bike, CreditCard, Landmark, Loader2, QrCode, ShoppingBag, Store as StoreIcon, Tag, Wallet } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { PAYMENT_METHOD_LABEL, type Fulfillment, type PaymentMethod } from '../../shared/domain'
import { Button, Empty, Field, Input, Spinner, toast } from '../components/ui'
import { api, ApiError } from '../lib/api'
import { cart, toApiItems, useCart } from '../lib/cart'
import { formatPhone, formatZip, money, newIdempotencyKey, parseMoney } from '../lib/format'
import { Link, navigate } from '../lib/router'
import type { Address, OrderDetail, Quote } from '../lib/types'
import { ShopHeader } from './ShopHeader'
import { refreshStorefront, useStorefront } from './useStore'

type MeResponse = { customer: { name: string; phone: string; email: string | null; marketingConsent: boolean } | null; addresses?: (Address & { id: number })[] }

const emptyAddress: Address = { street: '', number: '', complement: '', district: '', city: 'São Paulo', state: 'SP', zip: '', reference: '' }

const paymentIcon: Record<PaymentMethod, typeof QrCode> = { PIX: QrCode, CARD_ONLINE: CreditCard, CASH: Wallet, CARD_ON_DELIVERY: Landmark }
const paymentHint: Record<PaymentMethod, string> = {
  PIX: 'Aprovação na hora',
  CARD_ONLINE: 'Crédito ou débito',
  CASH: 'Pague ao receber',
  CARD_ON_DELIVERY: 'Maquininha na entrega/retirada',
}

export function Checkout() {
  const { store } = useStorefront()
  const { lines } = useCart()
  const [me, setMe] = useState<MeResponse | null>(null)
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [email, setEmail] = useState('')
  const [fulfillment, setFulfillment] = useState<Fulfillment>('DELIVERY')
  const [addressId, setAddressId] = useState<number | 'new'>('new')
  const [address, setAddress] = useState<Address>(emptyAddress)
  const [saveAddress, setSaveAddress] = useState(true)
  const [payment, setPayment] = useState<PaymentMethod | null>(null)
  const [changeFor, setChangeFor] = useState('')
  const [couponInput, setCouponInput] = useState('')
  const [coupon, setCoupon] = useState('')
  const [notes, setNotes] = useState('')
  const [acceptTerms, setAcceptTerms] = useState(false)
  const [marketing, setMarketing] = useState(false)
  const [quote, setQuote] = useState<Quote | null>(null)
  const [quoting, setQuoting] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [zipLoading, setZipLoading] = useState(false)
  // Uma chave por tentativa de checkout: duplo clique/retry não duplica pedido (RF-031).
  const idempotencyKey = useRef(newIdempotencyKey())

  useEffect(() => {
    api<MeResponse>('/v1/me')
      .then((data) => {
        setMe(data)
        if (data.customer) {
          setName(data.customer.name === 'Cliente' ? '' : data.customer.name)
          setPhone(formatPhone(data.customer.phone))
          setEmail(data.customer.email ?? '')
          setMarketing(data.customer.marketingConsent)
          if (data.addresses?.length) setAddressId(data.addresses[0].id)
        }
      })
      .catch(() => setMe({ customer: null }))
  }, [])

  useEffect(() => {
    if (!store) return
    if (!store.deliveryEnabled && fulfillment === 'DELIVERY') setFulfillment('PICKUP')
    if (!payment && store.paymentMethods.length) setPayment(store.paymentMethods[0])
  }, [store, fulfillment, payment])

  // Itens mudaram: nova tentativa.
  useEffect(() => {
    idempotencyKey.current = newIdempotencyKey()
  }, [lines])

  const addressComplete = address.street && address.number && address.district && address.city && address.state.length === 2 && address.zip.replace(/\D/g, '').length === 8
  const quoteBody = useMemo(
    () => ({
      items: toApiItems(lines),
      fulfillment,
      address: fulfillment === 'DELIVERY' && addressId === 'new' && addressComplete ? address : null,
      addressId: fulfillment === 'DELIVERY' && addressId !== 'new' ? addressId : null,
      couponCode: coupon || null,
      customerPhone: phone.replace(/\D/g, '').length >= 10 ? phone : null,
      paymentMethod: payment,
    }),
    [lines, fulfillment, address, addressId, addressComplete, coupon, phone, payment],
  )

  // Cotação ao vivo (preço, taxa, cupom, promessa) — RF-030.
  useEffect(() => {
    if (!lines.length) return
    const ctrl = new AbortController()
    setQuoting(true)
    const t = setTimeout(() => {
      api<Quote>('/v1/checkout/quote', { body: quoteBody, signal: ctrl.signal })
        .then((q) => setQuote(q))
        .catch(() => undefined)
        .finally(() => setQuoting(false))
    }, 350)
    return () => {
      clearTimeout(t)
      ctrl.abort()
    }
  }, [quoteBody, lines.length])

  const lookupZip = async (zip: string) => {
    const digits = zip.replace(/\D/g, '')
    if (digits.length !== 8) return
    setZipLoading(true)
    try {
      const res = await fetch(`https://viacep.com.br/ws/${digits}/json/`)
      const data = (await res.json()) as { logradouro?: string; bairro?: string; localidade?: string; uf?: string; erro?: boolean }
      if (!data.erro)
        setAddress((a) => ({ ...a, street: data.logradouro || a.street, district: data.bairro || a.district, city: data.localidade || a.city, state: data.uf || a.state }))
    } catch {
      // Consulta de CEP é conveniência; o cliente pode preencher manualmente.
    } finally {
      setZipLoading(false)
    }
  }

  if (!store) return <div className="page-center"><Spinner /></div>

  if (!lines.length)
    return (
      <div className="app-shell">
        <ShopHeader store={store} back={{ to: '/', label: 'Cardápio' }} />
        <main className="narrow">
          <Empty icon={<ShoppingBag size={28} />} title="Seu carrinho está vazio">
            <Link to="/">Voltar ao cardápio</Link>
          </Empty>
        </main>
      </div>
    )

  const couponIssue = quote?.issues.find((i) => i.code === 'COUPON_INVALID')
  const blockingIssues = quote?.issues.filter((i) => !(i.code === 'ADDRESS_REQUIRED' && fulfillment === 'DELIVERY' && !addressComplete && addressId === 'new')) ?? []

  const validate = () => {
    const e: Record<string, string> = {}
    if (name.trim().length < 2) e.name = 'Informe seu nome.'
    if (phone.replace(/\D/g, '').length < 10) e.phone = 'Informe um telefone com DDD.'
    if (fulfillment === 'DELIVERY' && addressId === 'new') {
      if (address.zip.replace(/\D/g, '').length !== 8) e.zip = 'CEP inválido.'
      if (!address.street.trim()) e.street = 'Informe a rua.'
      if (!address.number.trim()) e.number = 'Informe o número.'
      if (!address.district.trim()) e.district = 'Informe o bairro.'
      if (!address.city.trim()) e.city = 'Informe a cidade.'
    }
    if (!payment) e.payment = 'Escolha a forma de pagamento.'
    if (payment === 'CASH' && changeFor && quote && parseMoney(changeFor) < quote.totals.total) e.changeFor = 'O valor deve ser maior que o total.'
    if (!acceptTerms) e.terms = 'É necessário aceitar para concluir.'
    setErrors(e)
    return Object.keys(e).length === 0
  }

  const submit = async () => {
    if (!validate()) {
      document.querySelector('.field-error, .form-error')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      return
    }
    setSubmitting(true)
    try {
      const order = await api<OrderDetail>('/v1/orders', {
        body: {
          idempotencyKey: idempotencyKey.current,
          items: toApiItems(lines),
          fulfillment,
          address: fulfillment === 'DELIVERY' && addressId === 'new' ? address : null,
          addressId: fulfillment === 'DELIVERY' && addressId !== 'new' ? addressId : null,
          saveAddress: !!me?.customer && addressId === 'new' && saveAddress,
          paymentMethod: payment,
          changeForCents: payment === 'CASH' && changeFor ? parseMoney(changeFor) : null,
          couponCode: coupon || null,
          notes: notes || null,
          customer: { name, phone, email: email || null },
          marketingConsent: marketing,
          acceptTerms: true,
        },
      })
      cart.clear()
      void refreshStorefront()
      navigate(`/pedido/${order.trackingToken}`, { replace: true })
    } catch (error) {
      if (error instanceof ApiError) {
        // Erro de negócio: nova chave para a próxima tentativa (o pedido não foi criado).
        if (error.status === 422 || error.status === 400) idempotencyKey.current = newIdempotencyKey()
        if (error.details?.field) setErrors((e) => ({ ...e, [String(error.details!.field).replace('customer.', '')]: error.message }))
      }
      toast(error instanceof Error ? error.message : 'Não foi possível concluir o pedido.', 'error')
      api<Quote>('/v1/checkout/quote', { body: quoteBody }).then(setQuote).catch(() => undefined)
    } finally {
      setSubmitting(false)
    }
  }

  const setAddr = (patch: Partial<Address>) => setAddress((a) => ({ ...a, ...patch }))
  const totals = quote?.totals

  return (
    <div className="app-shell">
      <ShopHeader store={store} back={{ to: '/', label: 'Cardápio' }} />
      <main className="checkout-page">
        <div className="checkout-main">
          <h1 className="page-title">Finalizar pedido</h1>

          <section className="card">
            <h2 className="card-title">1. Seus dados</h2>
            {!me?.customer && (
              <p className="muted small">
                Já pediu antes? <Link to="/conta?voltar=checkout">Entre com seu telefone</Link> para usar endereços salvos. Não é obrigatório.
              </p>
            )}
            <div className="grid-2">
              <Field label="Nome" error={errors.name}>
                <Input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" maxLength={80} />
              </Field>
              <Field label="Celular (WhatsApp)" error={errors.phone} hint="Para avisos sobre o pedido.">
                <Input value={phone} onChange={(e) => setPhone(formatPhone(e.target.value))} inputMode="tel" autoComplete="tel" placeholder="(11) 99999-9999" disabled={!!me?.customer} />
              </Field>
            </div>
            <Field label="E-mail (opcional)">
              <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" maxLength={120} />
            </Field>
          </section>

          <section className="card">
            <h2 className="card-title">2. Como você quer receber?</h2>
            <div className="choice-grid">
              <button type="button" className={`choice ${fulfillment === 'DELIVERY' ? 'selected' : ''}`} disabled={!store.deliveryEnabled} onClick={() => setFulfillment('DELIVERY')} aria-pressed={fulfillment === 'DELIVERY'}>
                <Bike size={20} />
                <span>Entrega</span>
                <small>{store.deliveryEnabled ? `${store.estimate.deliveryMin}–${store.estimate.deliveryMax} min` : 'Indisponível'}</small>
              </button>
              <button type="button" className={`choice ${fulfillment === 'PICKUP' ? 'selected' : ''}`} disabled={!store.pickupEnabled} onClick={() => setFulfillment('PICKUP')} aria-pressed={fulfillment === 'PICKUP'}>
                <StoreIcon size={20} />
                <span>Retirada</span>
                <small>{store.pickupEnabled ? `${store.estimate.pickupMin}–${store.estimate.pickupMax} min` : 'Indisponível'}</small>
              </button>
            </div>

            {fulfillment === 'PICKUP' && (
              <p className="pickup-info">
                <StoreIcon size={16} /> Retire em: <strong>{store.address}</strong>
              </p>
            )}

            {fulfillment === 'DELIVERY' && (
              <div className="address-block">
                {me?.addresses && me.addresses.length > 0 && (
                  <div className="saved-addresses">
                    {me.addresses.map((a) => (
                      <label key={a.id} className={`option-row ${addressId === a.id ? 'checked' : ''}`}>
                        <input type="radio" name="addr" checked={addressId === a.id} onChange={() => setAddressId(a.id)} />
                        <span>
                          <strong>{a.label || 'Endereço'}</strong> — {a.street}, {a.number}
                          {a.complement ? ` (${a.complement})` : ''} · {a.district}
                        </span>
                      </label>
                    ))}
                    <label className={`option-row ${addressId === 'new' ? 'checked' : ''}`}>
                      <input type="radio" name="addr" checked={addressId === 'new'} onChange={() => setAddressId('new')} />
                      <span>Usar outro endereço</span>
                    </label>
                  </div>
                )}
                {addressId === 'new' && (
                  <>
                    <div className="grid-3">
                      <Field label="CEP" error={errors.zip} hint={zipLoading ? 'Buscando…' : undefined}>
                        <Input
                          value={address.zip}
                          inputMode="numeric"
                          autoComplete="postal-code"
                          onChange={(e) => {
                            const zip = formatZip(e.target.value)
                            setAddr({ zip })
                            if (zip.length === 9) void lookupZip(zip)
                          }}
                          placeholder="00000-000"
                        />
                      </Field>
                      <Field label="Rua" error={errors.street} className="span-2">
                        <Input value={address.street} onChange={(e) => setAddr({ street: e.target.value })} autoComplete="address-line1" maxLength={120} />
                      </Field>
                    </div>
                    <div className="grid-3">
                      <Field label="Número" error={errors.number}>
                        <Input value={address.number} onChange={(e) => setAddr({ number: e.target.value })} maxLength={20} />
                      </Field>
                      <Field label="Complemento" className="span-2">
                        <Input value={address.complement ?? ''} onChange={(e) => setAddr({ complement: e.target.value })} placeholder="Apto, bloco…" maxLength={80} />
                      </Field>
                    </div>
                    <div className="grid-3">
                      <Field label="Bairro" error={errors.district}>
                        <Input value={address.district} onChange={(e) => setAddr({ district: e.target.value })} maxLength={80} />
                      </Field>
                      <Field label="Cidade" error={errors.city}>
                        <Input value={address.city} onChange={(e) => setAddr({ city: e.target.value })} maxLength={80} />
                      </Field>
                      <Field label="UF">
                        <Input value={address.state} onChange={(e) => setAddr({ state: e.target.value.toUpperCase().slice(0, 2) })} maxLength={2} />
                      </Field>
                    </div>
                    <Field label="Ponto de referência (opcional)">
                      <Input value={address.reference ?? ''} onChange={(e) => setAddr({ reference: e.target.value })} maxLength={120} />
                    </Field>
                    {me?.customer && (
                      <label className="check">
                        <input type="checkbox" checked={saveAddress} onChange={(e) => setSaveAddress(e.target.checked)} /> Salvar este endereço na minha conta
                      </label>
                    )}
                  </>
                )}
                {quote?.zone && <p className="zone-ok">Entregamos em {quote.zone.name}. Taxa: {quote.totals.deliveryFee ? money(quote.totals.deliveryFee) : 'grátis'}.</p>}
              </div>
            )}
          </section>

          <section className="card">
            <h2 className="card-title">3. Pagamento</h2>
            <div className="choice-grid pay">
              {store.paymentMethods.map((m) => {
                const Icon = paymentIcon[m]
                return (
                  <button type="button" key={m} className={`choice ${payment === m ? 'selected' : ''}`} onClick={() => setPayment(m)} aria-pressed={payment === m}>
                    <Icon size={20} />
                    <span>{PAYMENT_METHOD_LABEL[m]}</span>
                    <small>{paymentHint[m]}</small>
                  </button>
                )
              })}
            </div>
            {errors.payment && <p className="form-error">{errors.payment}</p>}
            {payment === 'CASH' && (
              <Field label="Troco para quanto? (opcional)" error={errors.changeFor}>
                <Input value={changeFor} onChange={(e) => setChangeFor(e.target.value)} inputMode="decimal" placeholder="Ex.: 100,00" />
              </Field>
            )}
            {payment === 'CARD_ONLINE' && <p className="muted small">Você informará os dados do cartão no ambiente seguro do provedor de pagamento. Não armazenamos dados de cartão.</p>}

            <div className="coupon-row">
              <Field label="Cupom de desconto" error={coupon && couponIssue ? couponIssue.message : null} hint={quote?.coupon ? `✓ ${quote.coupon.message}` : undefined}>
                <Input value={couponInput} onChange={(e) => setCouponInput(e.target.value.toUpperCase())} placeholder="CÓDIGO" maxLength={40} />
              </Field>
              {coupon ? (
                <Button variant="ghost" onClick={() => { setCoupon(''); setCouponInput('') }}>Remover</Button>
              ) : (
                <Button variant="secondary" onClick={() => setCoupon(couponInput.trim())} disabled={!couponInput.trim()}>
                  <Tag size={16} /> Aplicar
                </Button>
              )}
            </div>

            <Field label="Observação geral do pedido (opcional)">
              <Input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} placeholder="Ex.: interfone com defeito, ligar ao chegar" />
            </Field>
          </section>
        </div>

        <aside className="checkout-summary card">
          <h2 className="card-title">Resumo</h2>
          <ul className="summary-lines">
            {lines.map((l, i) => {
              const ql = quote?.lines[i]
              return (
                <li key={l.key}>
                  <span>
                    <b>{l.quantity}x</b> {l.name}
                    {l.optionNames.length > 0 && <small>{l.optionNames.join(', ')}</small>}
                  </span>
                  <span>{money(ql?.totalCents ?? l.unitPriceCents * l.quantity)}</span>
                </li>
              )
            })}
          </ul>
          <div className="summary-totals">
            <div><span>Subtotal</span><span>{totals ? money(totals.subtotal) : '—'}</span></div>
            {!!totals?.discount && <div className="discount"><span>Desconto</span><span>− {money(totals.discount)}</span></div>}
            {fulfillment === 'DELIVERY' && (
              <div><span>Entrega</span><span>{quote?.zone ? (totals!.deliveryFee ? money(totals!.deliveryFee) : 'Grátis') : 'Informe o endereço'}</span></div>
            )}
            <div className="total"><span>Total</span><strong>{totals ? money(totals.total) : '—'}{quoting && <Loader2 size={14} className="spin" />}</strong></div>
          </div>
          {quote && (
            <p className="estimate">
              Previsão: <strong>{quote.estimate.min}–{quote.estimate.max} min</strong> {fulfillment === 'DELIVERY' ? 'para entrega' : 'para retirada'}
            </p>
          )}
          {blockingIssues.filter((i) => i.code !== 'COUPON_INVALID').length > 0 && (
            <div className="issues" role="alert">
              {blockingIssues
                .filter((i) => i.code !== 'COUPON_INVALID')
                .map((i, idx) => (
                  <p key={idx}><AlertTriangle size={14} /> {i.message}</p>
                ))}
            </div>
          )}

          <label className={`check ${errors.terms ? 'check-error' : ''}`}>
            <input type="checkbox" checked={acceptTerms} onChange={(e) => setAcceptTerms(e.target.checked)} />
            <span>Li e aceito a política de cancelamento e o uso dos meus dados para preparar e entregar este pedido.</span>
          </label>
          {errors.terms && <p className="form-error">{errors.terms}</p>}
          <label className="check">
            <input type="checkbox" checked={marketing} onChange={(e) => setMarketing(e.target.checked)} />
            <span>Quero receber promoções pelo WhatsApp (opcional, pode cancelar quando quiser).</span>
          </label>
          {store.cancellationPolicy && <details className="policy"><summary>Política de cancelamento</summary><p>{store.cancellationPolicy}</p></details>}

          <Button size="lg" className="full" loading={submitting} onClick={submit} disabled={!quote || (blockingIssues.filter((i) => i.code !== 'COUPON_INVALID' && i.code !== 'ADDRESS_REQUIRED').length > 0) || !!(coupon && couponIssue)}>
            {payment === 'PIX' ? 'Gerar Pix e fazer pedido' : payment === 'CARD_ONLINE' ? 'Ir para pagamento' : 'Fazer pedido'}
            {totals ? ` · ${money(totals.total)}` : ''}
          </Button>
          <p className="muted small center">O pedido só é considerado aceito após a confirmação da loja.</p>
        </aside>
      </main>
    </div>
  )
}
