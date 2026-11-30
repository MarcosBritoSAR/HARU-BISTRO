import { ArrowDownCircle, ArrowUpCircle, Lock, Unlock } from 'lucide-react'
import { useState } from 'react'
import { PAYMENT_METHOD_LABEL, type PaymentMethod } from '../../shared/domain'
import { Button, ErrorBlock, Field, Input, Modal, Spinner, toast, toastError, useAsync } from '../components/ui'
import { api } from '../lib/api'
import { dateTime, money, parseMoney } from '../lib/format'
import { PageHeader } from './shared'

type Session = {
  id: number
  openedBy: string
  openedAt: string
  openingCents: number
  closedBy: string | null
  closedAt: string | null
  countedCents: number | null
  differenceCents: number | null
  note: string | null
  sales: { method: PaymentMethod; orders: number; total: number }[]
  movements: { id: number; type: string; amountCents: number; reason: string; user: string; at: string }[]
  cashSalesCents: number
  suppliesCents: number
  withdrawalsCents: number
  expectedCents: number
}

export function CashRegister() {
  const { data, error, reload } = useAsync(() => api<{ current: Session | null; history: Session[] }>('/v1/admin/cash'))
  const [modal, setModal] = useState<'open' | 'SUPPLY' | 'WITHDRAWAL' | 'close' | null>(null)
  if (error) return <ErrorBlock error={error} onRetry={reload} />
  if (!data) return <Spinner />
  const s = data.current
  return (
    <div>
      <PageHeader
        title="Caixa"
        subtitle="Vendas entram no caixa quando o pedido é concluído e o pagamento é confirmado."
        actions={
          s ? (
            <>
              <Button variant="secondary" onClick={() => setModal('SUPPLY')}><ArrowDownCircle size={16} /> Suprimento</Button>
              <Button variant="secondary" onClick={() => setModal('WITHDRAWAL')}><ArrowUpCircle size={16} /> Sangria</Button>
              <Button variant="danger" onClick={() => setModal('close')}><Lock size={16} /> Fechar caixa</Button>
            </>
          ) : (
            <Button onClick={() => setModal('open')}><Unlock size={16} /> Abrir caixa</Button>
          )
        }
      />
      {s ? (
        <>
          <p className="muted">Aberto por {s.openedBy} em {dateTime(s.openedAt)}</p>
          <div className="kpi-row">
            <div className="kpi"><span>Fundo de troco</span><strong>{money(s.openingCents)}</strong></div>
            <div className="kpi"><span>Vendas em dinheiro</span><strong>{money(s.cashSalesCents)}</strong></div>
            <div className="kpi"><span>Suprimentos − sangrias</span><strong>{money(s.suppliesCents - s.withdrawalsCents)}</strong></div>
            <div className="kpi highlight"><span>Esperado em dinheiro</span><strong>{money(s.expectedCents)}</strong></div>
          </div>
          <SessionTables s={s} />
        </>
      ) : (
        <div className="card"><p>Nenhum caixa aberto. Abra o caixa no início do turno informando o fundo de troco.</p></div>
      )}

      <h2 className="section-title mt-lg">Fechamentos anteriores</h2>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Abertura</th><th>Fechamento</th><th className="num">Esperado</th><th className="num">Contado</th><th className="num">Diferença</th><th>Justificativa</th></tr></thead>
          <tbody>
            {data.history.map((h) => (
              <tr key={h.id}>
                <td>{dateTime(h.openedAt)} · {h.openedBy}</td>
                <td>{dateTime(h.closedAt)} · {h.closedBy}</td>
                <td className="num">{money(h.expectedCents)}</td>
                <td className="num">{money(h.countedCents)}</td>
                <td className={`num ${h.differenceCents ? 'danger-text' : 'ok-text'}`}>{money(h.differenceCents)}</td>
                <td>{h.note ?? '—'}</td>
              </tr>
            ))}
            {!data.history.length && <tr><td colSpan={6} className="muted">Nenhum fechamento.</td></tr>}
          </tbody>
        </table>
      </div>
      {modal && <CashModal mode={modal} expected={s?.expectedCents ?? 0} onClose={() => setModal(null)} onDone={() => reload(true)} />}
    </div>
  )
}

function SessionTables({ s }: { s: Session }) {
  return (
    <div className="two-col even">
      <section className="card">
        <h3 className="card-title">Vendas por forma de pagamento</h3>
        <table className="table compact">
          <tbody>
            {s.sales.map((x) => <tr key={x.method}><td>{PAYMENT_METHOD_LABEL[x.method]}</td><td className="num">{x.orders} pedido(s)</td><td className="num">{money(x.total)}</td></tr>)}
            {!s.sales.length && <tr><td className="muted">Nenhuma venda concluída neste caixa.</td></tr>}
          </tbody>
        </table>
      </section>
      <section className="card">
        <h3 className="card-title">Movimentações</h3>
        <table className="table compact">
          <tbody>
            {s.movements.map((m) => <tr key={m.id}><td>{m.type === 'SUPPLY' ? 'Suprimento' : 'Sangria'}</td><td>{m.reason}<br /><small className="muted">{m.user} · {dateTime(m.at)}</small></td><td className="num">{money(m.amountCents)}</td></tr>)}
            {!s.movements.length && <tr><td className="muted">Nenhuma movimentação.</td></tr>}
          </tbody>
        </table>
      </section>
    </div>
  )
}

function CashModal({ mode, expected, onClose, onDone }: { mode: 'open' | 'SUPPLY' | 'WITHDRAWAL' | 'close'; expected: number; onClose: () => void; onDone: () => void }) {
  const [amount, setAmount] = useState('')
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const cents = parseMoney(amount || '0')
  const diff = cents - expected
  const submit = async () => {
    setBusy(true)
    try {
      if (mode === 'open') await api('/v1/admin/cash/open', { body: { openingCents: cents } })
      else if (mode === 'close') await api('/v1/admin/cash/close', { body: { countedCents: cents, note: text || null } })
      else await api('/v1/admin/cash/movements', { body: { type: mode, amountCents: cents, reason: text } })
      toast('Registrado.')
      onDone()
      onClose()
    } catch (e) {
      toastError(e)
    } finally {
      setBusy(false)
    }
  }
  const title = { open: 'Abrir caixa', SUPPLY: 'Suprimento', WITHDRAWAL: 'Sangria', close: 'Fechar caixa' }[mode]
  const needsText = mode === 'SUPPLY' || mode === 'WITHDRAWAL' || (mode === 'close' && amount !== '' && diff !== 0)
  return (
    <Modal title={title} onClose={onClose} size="sm" footer={<Button loading={busy} disabled={amount === '' || (needsText && !text.trim())} onClick={submit}>Confirmar</Button>}>
      <Field label={mode === 'open' ? 'Fundo de troco (R$)' : mode === 'close' ? 'Dinheiro contado na gaveta (R$)' : 'Valor (R$)'}>
        <Input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" autoFocus placeholder="0,00" />
      </Field>
      {mode === 'close' && amount !== '' && (
        <p className={diff === 0 ? 'ok-text' : 'danger-text'}>Esperado {money(expected)} · diferença {money(diff)}</p>
      )}
      {(mode !== 'open') && (
        <Field label={mode === 'close' ? 'Justificativa (obrigatória se houver diferença)' : 'Motivo'}>
          <Input value={text} onChange={(e) => setText(e.target.value)} maxLength={200} />
        </Field>
      )}
    </Modal>
  )
}
