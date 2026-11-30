import { useEffect, useRef, useState } from 'react'
import { PAYMENT_METHOD_LABEL, PAYMENT_METHODS, type Fulfillment, type PaymentMethod } from '../../shared/domain'
import { Button, Field, Input, Select, toast, toastError } from '../components/ui'
import { api } from '../lib/api'
import { formatPhone, formatZip, money, newIdempotencyKey, parseMoney } from '../lib/format'
import { navigate } from '../lib/router'
import type { Address, OrderDetail, Quote } from '../lib/types'
import { LinesEditor, type PickedLine } from './ProductPicker'
import { PageHeader } from './shared'

/** Pedido criado pelo atendente (telefone/WhatsApp/balcão) — mesma regra e idempotência do canal web. */
export function NewOrder() {
  const [lines, setLines] = useState<PickedLine[]>([])
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [origin, setOrigin] = useState<'PHONE' | 'WHATSAPP' | 'ADMIN'>('PHONE')
  const [fulfillment, setFulfillment] = useState<Fulfillment>('DELIVERY')
  const [address, setAddress] = useState<Address>({ street: '', number: '', complement: '', district: '', city: 'São Paulo', state: 'SP', zip: '', reference: '' })
  const [payment, setPayment] = useState<PaymentMethod>('CASH')
  const [changeFor, setChangeFor] = useState('')
  const [coupon, setCoupon] = useState('')
  const [notes, setNotes] = useState('')
  const [quote, setQuote] = useState<Quote | null>(null)
  const [busy, setBusy] = useState(false)
  const key = useRef(newIdempotencyKey('admin'))

  const items = lines.map((l) => ({ productId: l.productId, quantity: l.quantity, optionIds: l.optionIds, notes: l.notes || undefined }))
  const addressOk = address.street && address.number && address.district && address.zip.replace(/\D/g, '').length === 8

  useEffect(() => {
    if (!lines.length) return setQuote(null)
    const t = setTimeout(() => {
      api<Quote>('/v1/checkout/quote', {
        body: { items, fulfillment, address: fulfillment === 'DELIVERY' && addressOk ? address : null, couponCode: coupon || null, customerPhone: phone || null },
      })
        .then(setQuote)
        .catch(() => undefined)
    }, 300)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, fulfillment, address, coupon, phone])

  const submit = async () => {
    setBusy(true)
    try {
      const order = await api<OrderDetail>('/v1/admin/orders', {
        body: {
          idempotencyKey: key.current,
          items,
          fulfillment,
          address: fulfillment === 'DELIVERY' ? address : null,
          paymentMethod: payment,
          changeForCents: payment === 'CASH' && changeFor ? parseMoney(changeFor) : null,
          couponCode: coupon || null,
          notes: notes || null,
          customer: { name, phone },
          origin,
        },
      })
      toast(`Pedido ${order.publicNumber} criado.`)
      navigate('/admin')
    } catch (e) {
      key.current = newIdempotencyKey('admin')
      toastError(e)
    } finally {
      setBusy(false)
    }
  }

  const setAddr = (p: Partial<Address>) => setAddress((a) => ({ ...a, ...p }))
  const issues = quote?.issues.filter((i) => !(i.code === 'ADDRESS_REQUIRED' && !addressOk)) ?? []

  return (
    <div>
      <PageHeader title="Novo pedido manual" subtitle="Para pedidos recebidos por telefone, WhatsApp ou balcão." />
      <div className="two-col">
        <div>
          <section className="card">
            <h2 className="card-title">Itens</h2>
            <LinesEditor lines={lines} onChange={setLines} />
          </section>
          <section className="card">
            <h2 className="card-title">Cliente</h2>
            <div className="grid-3">
              <Field label="Nome"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
              <Field label="Telefone"><Input value={phone} onChange={(e) => setPhone(formatPhone(e.target.value))} inputMode="tel" /></Field>
              <Field label="Origem">
                <Select value={origin} onChange={(e) => setOrigin(e.target.value as typeof origin)}>
                  <option value="PHONE">Telefone</option>
                  <option value="WHATSAPP">WhatsApp</option>
                  <option value="ADMIN">Balcão</option>
                </Select>
              </Field>
            </div>
          </section>
          <section className="card">
            <h2 className="card-title">Entrega</h2>
            <div className="seg">
              <button className={fulfillment === 'DELIVERY' ? 'active' : ''} onClick={() => setFulfillment('DELIVERY')}>Entrega</button>
              <button className={fulfillment === 'PICKUP' ? 'active' : ''} onClick={() => setFulfillment('PICKUP')}>Retirada</button>
            </div>
            {fulfillment === 'DELIVERY' && (
              <>
                <div className="grid-3">
                  <Field label="CEP"><Input value={address.zip} onChange={(e) => setAddr({ zip: formatZip(e.target.value) })} /></Field>
                  <Field label="Rua" className="span-2"><Input value={address.street} onChange={(e) => setAddr({ street: e.target.value })} /></Field>
                </div>
                <div className="grid-3">
                  <Field label="Número"><Input value={address.number} onChange={(e) => setAddr({ number: e.target.value })} /></Field>
                  <Field label="Complemento"><Input value={address.complement ?? ''} onChange={(e) => setAddr({ complement: e.target.value })} /></Field>
                  <Field label="Bairro"><Input value={address.district} onChange={(e) => setAddr({ district: e.target.value })} /></Field>
                </div>
                <div className="grid-3">
                  <Field label="Cidade"><Input value={address.city} onChange={(e) => setAddr({ city: e.target.value })} /></Field>
                  <Field label="UF"><Input value={address.state} maxLength={2} onChange={(e) => setAddr({ state: e.target.value.toUpperCase() })} /></Field>
                  <Field label="Referência"><Input value={address.reference ?? ''} onChange={(e) => setAddr({ reference: e.target.value })} /></Field>
                </div>
              </>
            )}
          </section>
        </div>
        <aside className="card sticky">
          <h2 className="card-title">Pagamento e resumo</h2>
          <Field label="Forma de pagamento">
            <Select value={payment} onChange={(e) => setPayment(e.target.value as PaymentMethod)}>
              {PAYMENT_METHODS.map((m) => <option key={m} value={m}>{PAYMENT_METHOD_LABEL[m]}</option>)}
            </Select>
          </Field>
          {payment === 'CASH' && <Field label="Troco para"><Input value={changeFor} onChange={(e) => setChangeFor(e.target.value)} placeholder="100,00" /></Field>}
          {['PIX', 'CARD_ONLINE'].includes(payment) && <p className="muted small">O cliente receberá o link de acompanhamento para pagar.</p>}
          <Field label="Cupom"><Input value={coupon} onChange={(e) => setCoupon(e.target.value.toUpperCase())} /></Field>
          <Field label="Observação"><Input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} /></Field>
          {quote && (
            <div className="summary-totals">
              <div><span>Subtotal</span><span>{money(quote.totals.subtotal)}</span></div>
              {quote.totals.discount > 0 && <div className="discount"><span>Desconto</span><span>− {money(quote.totals.discount)}</span></div>}
              {fulfillment === 'DELIVERY' && <div><span>Entrega {quote.zone && `(${quote.zone.name})`}</span><span>{money(quote.totals.deliveryFee)}</span></div>}
              <div className="total"><span>Total</span><strong>{money(quote.totals.total)}</strong></div>
              <p className="muted small">Previsão {quote.estimate.min}–{quote.estimate.max} min</p>
            </div>
          )}
          {issues.length > 0 && <div className="issues">{issues.map((i, n) => <p key={n}>{i.message}</p>)}</div>}
          <Button size="lg" className="full" loading={busy} disabled={!lines.length || name.trim().length < 2 || phone.replace(/\D/g, '').length < 10 || issues.length > 0} onClick={submit}>
            Criar pedido
          </Button>
        </aside>
      </div>
    </div>
  )
}
