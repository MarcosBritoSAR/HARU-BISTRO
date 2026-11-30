import { Pencil, Plus } from 'lucide-react'
import { useState } from 'react'
import { Button, Empty, ErrorBlock, Field, Input, Modal, Select, Spinner, Toggle, toast, toastError, useAsync } from '../components/ui'
import { api } from '../lib/api'
import { centsToInput, date, money, parseMoney } from '../lib/format'
import { PageHeader } from './shared'

type Coupon = {
  id: number
  code: string
  description: string | null
  type: 'PERCENT' | 'FIXED' | 'FREE_DELIVERY'
  value: number
  maxDiscountCents: number | null
  minOrderCents: number
  maxUses: number | null
  maxUsesPerCustomer: number | null
  firstOrderOnly: boolean
  categoryIds: number[]
  startsAt: string | null
  endsAt: string | null
  active: boolean
  used: number
  reserved: number
  discountTotal: number
}

const describe = (c: Coupon) => (c.type === 'PERCENT' ? `${c.value}% de desconto` : c.type === 'FIXED' ? `${money(c.value)} de desconto` : 'Frete grátis')

export function Coupons() {
  const { data, error, reload } = useAsync(() => api<Coupon[]>('/v1/admin/coupons'))
  const [editing, setEditing] = useState<Coupon | 'new' | null>(null)
  if (error) return <ErrorBlock error={error} onRetry={reload} />
  if (!data) return <Spinner />
  return (
    <div>
      <PageHeader title="Cupons" subtitle="Regras são validadas no servidor no checkout; o uso fica reservado até a confirmação do pedido." actions={<Button onClick={() => setEditing('new')}><Plus size={16} /> Novo cupom</Button>} />
      {!data.length ? <Empty title="Nenhum cupom" /> : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Código</th><th>Benefício</th><th>Regras</th><th>Vigência</th><th className="num">Usos</th><th className="num">Desconto concedido</th><th></th></tr></thead>
            <tbody>
              {data.map((c) => (
                <tr key={c.id} className={c.active ? '' : 'muted'}>
                  <td><strong className="mono">{c.code}</strong> {!c.active && <small className="badge">Inativo</small>}<br /><small className="muted">{c.description}</small></td>
                  <td>{describe(c)}{c.maxDiscountCents ? ` (máx. ${money(c.maxDiscountCents)})` : ''}</td>
                  <td className="small">
                    {c.minOrderCents > 0 && <>Mín. {money(c.minOrderCents)}<br /></>}
                    {c.firstOrderOnly && <>1º pedido<br /></>}
                    {c.maxUsesPerCustomer && <>{c.maxUsesPerCustomer}x por cliente<br /></>}
                    {c.categoryIds.length > 0 && <>Categorias específicas</>}
                  </td>
                  <td className="small">{c.startsAt ? date(c.startsAt) : 'Imediato'} → {c.endsAt ? date(c.endsAt) : 'sem fim'}</td>
                  <td className="num">{c.used}{c.maxUses ? `/${c.maxUses}` : ''}{c.reserved ? <small className="muted"> (+{c.reserved} reserv.)</small> : null}</td>
                  <td className="num">{money(c.discountTotal)}</td>
                  <td><Button size="sm" variant="secondary" onClick={() => setEditing(c)}><Pencil size={14} /> Editar</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && <CouponForm coupon={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => reload(true)} />}
    </div>
  )
}

function CouponForm({ coupon, onClose, onSaved }: { coupon: Coupon | null; onClose: () => void; onSaved: () => void }) {
  const cats = useAsync(() => api<{ id: number; name: string }[]>('/v1/admin/categories'))
  const [f, setF] = useState({
    code: coupon?.code ?? '',
    description: coupon?.description ?? '',
    type: coupon?.type ?? 'PERCENT',
    value: coupon ? (coupon.type === 'FIXED' ? centsToInput(coupon.value) : String(coupon.value)) : '10',
    maxDiscount: centsToInput(coupon?.maxDiscountCents),
    minOrder: centsToInput(coupon?.minOrderCents ?? 0),
    maxUses: coupon?.maxUses ? String(coupon.maxUses) : '',
    maxPerCustomer: coupon?.maxUsesPerCustomer ? String(coupon.maxUsesPerCustomer) : '',
    firstOrderOnly: coupon?.firstOrderOnly ?? false,
    categoryIds: coupon?.categoryIds ?? [],
    startsAt: coupon?.startsAt?.slice(0, 10) ?? '',
    endsAt: coupon?.endsAt?.slice(0, 10) ?? '',
    active: coupon?.active ?? true,
  })
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    try {
      const body = {
        code: f.code,
        description: f.description || null,
        type: f.type,
        value: f.type === 'FIXED' ? parseMoney(f.value) : f.type === 'PERCENT' ? Number(f.value) : 0,
        maxDiscountCents: f.maxDiscount ? parseMoney(f.maxDiscount) : null,
        minOrderCents: parseMoney(f.minOrder || '0'),
        maxUses: f.maxUses ? Number(f.maxUses) : null,
        maxUsesPerCustomer: f.maxPerCustomer ? Number(f.maxPerCustomer) : null,
        firstOrderOnly: f.firstOrderOnly,
        categoryIds: f.categoryIds,
        startsAt: f.startsAt ? new Date(`${f.startsAt}T00:00:00`).toISOString() : null,
        endsAt: f.endsAt ? new Date(`${f.endsAt}T23:59:59`).toISOString() : null,
        active: f.active,
      }
      if (coupon) await api(`/v1/admin/coupons/${coupon.id}`, { method: 'PUT', body })
      else await api('/v1/admin/coupons', { body })
      toast('Cupom salvo.')
      onSaved()
      onClose()
    } catch (e) {
      toastError(e)
    } finally {
      setBusy(false)
    }
  }
  const preview =
    f.type === 'PERCENT' ? `${f.value || 0}% de desconto${f.maxDiscount ? ` (até R$ ${f.maxDiscount})` : ''}` : f.type === 'FIXED' ? `R$ ${f.value || '0'} de desconto` : 'Frete grátis'
  return (
    <Modal title={coupon ? `Editar ${coupon.code}` : 'Novo cupom'} onClose={onClose} size="lg" footer={<Button loading={busy} disabled={f.code.length < 3} onClick={save}>Salvar</Button>}>
      <div className="grid-2">
        <Field label="Código"><Input value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase().replace(/\s/g, '') })} className="input mono" /></Field>
        <Field label="Descrição exibida ao cliente"><Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
      </div>
      <div className="grid-3">
        <Field label="Tipo">
          <Select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value as Coupon['type'] })}>
            <option value="PERCENT">Percentual</option>
            <option value="FIXED">Valor fixo</option>
            <option value="FREE_DELIVERY">Frete grátis</option>
          </Select>
        </Field>
        {f.type !== 'FREE_DELIVERY' && <Field label={f.type === 'PERCENT' ? 'Percentual (%)' : 'Valor (R$)'}><Input value={f.value} onChange={(e) => setF({ ...f, value: e.target.value })} inputMode="decimal" /></Field>}
        {f.type === 'PERCENT' && <Field label="Desconto máximo (R$)"><Input value={f.maxDiscount} onChange={(e) => setF({ ...f, maxDiscount: e.target.value })} inputMode="decimal" /></Field>}
      </div>
      <div className="grid-3">
        <Field label="Pedido mínimo (R$)"><Input value={f.minOrder} onChange={(e) => setF({ ...f, minOrder: e.target.value })} inputMode="decimal" /></Field>
        <Field label="Limite total de usos"><Input type="number" min={1} value={f.maxUses} onChange={(e) => setF({ ...f, maxUses: e.target.value })} /></Field>
        <Field label="Limite por cliente"><Input type="number" min={1} value={f.maxPerCustomer} onChange={(e) => setF({ ...f, maxPerCustomer: e.target.value })} /></Field>
      </div>
      <div className="grid-2">
        <Field label="Início"><Input type="date" value={f.startsAt} onChange={(e) => setF({ ...f, startsAt: e.target.value })} /></Field>
        <Field label="Fim"><Input type="date" value={f.endsAt} onChange={(e) => setF({ ...f, endsAt: e.target.value })} /></Field>
      </div>
      <Field label="Válido somente para as categorias (vazio = todo o cardápio)">
        <div className="chip-row">
          {cats.data?.map((c) => (
            <button key={c.id} type="button" className={`chip ${f.categoryIds.includes(c.id) ? 'active' : ''}`} onClick={() => setF({ ...f, categoryIds: f.categoryIds.includes(c.id) ? f.categoryIds.filter((x) => x !== c.id) : [...f.categoryIds, c.id] })}>
              {c.name}
            </button>
          ))}
        </div>
      </Field>
      <Toggle checked={f.firstOrderOnly} onChange={(v) => setF({ ...f, firstOrderOnly: v })} label="Somente primeiro pedido do cliente" />
      <Toggle checked={f.active} onChange={(v) => setF({ ...f, active: v })} label="Ativo" />
      <p className="sandbox">Simulação: <strong>{preview}</strong>{parseMoney(f.minOrder || '0') > 0 ? ` em pedidos a partir de R$ ${f.minOrder}` : ''}. Cupons não se acumulam: um por pedido.</p>
    </Modal>
  )
}
