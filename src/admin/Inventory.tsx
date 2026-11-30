import { AlertTriangle, ArrowDownUp, History, Pencil, Plus } from 'lucide-react'
import { useState } from 'react'
import { Button, ErrorBlock, Field, Input, Modal, Select, Spinner, Toggle, toast, toastError, useAsync } from '../components/ui'
import { api } from '../lib/api'
import { centsToInput, dateTime, money, parseMoney } from '../lib/format'
import { PageHeader } from './shared'

type Item = { id: number; name: string; unit: string; stockQty: number; minQty: number; unitCostCents: number; supplier: string | null; perishable: boolean; active: boolean; low: boolean; usedBy: number }
type Movement = { id: number; type: string; quantity: number; balanceAfter: number; reason: string | null; orderNumber: string | null; createdAt: string; itemName: string; unit: string; userName: string | null }

const MOVE_LABEL: Record<string, string> = { IN: 'Entrada', OUT: 'Saída (pedido)', REVERSAL: 'Estorno', LOSS: 'Perda', ADJUST: 'Ajuste', INVENTORY: 'Inventário' }
const UNITS = ['g', 'kg', 'ml', 'l', 'un', 'folha', 'pct']
const qty = (n: number) => n.toLocaleString('pt-BR', { maximumFractionDigits: 3 })

export function Inventory() {
  const { data, error, reload } = useAsync(() => api<Item[]>('/v1/admin/inventory'))
  const [editing, setEditing] = useState<Item | 'new' | null>(null)
  const [moving, setMoving] = useState<Item | null>(null)
  const [history, setHistory] = useState<Item | 'all' | null>(null)
  const [onlyLow, setOnlyLow] = useState(false)

  if (error) return <ErrorBlock error={error} onRetry={reload} />
  if (!data) return <Spinner />
  const list = data.filter((i) => !onlyLow || i.low)
  const totalValue = data.reduce((s, i) => s + Math.max(0, i.stockQty) * i.unitCostCents, 0)
  const lowCount = data.filter((i) => i.low && i.active).length

  return (
    <div>
      <PageHeader
        title="Estoque"
        subtitle="Insumos são baixados automaticamente pela ficha técnica quando o pedido é criado e estornados se ele for cancelado."
        actions={
          <>
            <Button variant="ghost" onClick={() => setHistory('all')}><History size={16} /> Movimentações</Button>
            <Button onClick={() => setEditing('new')}><Plus size={16} /> Novo insumo</Button>
          </>
        }
      />
      <div className="kpi-row compact">
        <div className="kpi"><span>Insumos ativos</span><strong>{data.filter((i) => i.active).length}</strong></div>
        <div className={`kpi ${lowCount ? 'warn' : ''}`}><span>Abaixo do mínimo</span><strong>{lowCount}</strong></div>
        <div className="kpi"><span>Valor em estoque (custo)</span><strong>{money(Math.round(totalValue))}</strong></div>
      </div>
      <label className="check"><input type="checkbox" checked={onlyLow} onChange={(e) => setOnlyLow(e.target.checked)} /> Mostrar só abaixo do mínimo</label>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr><th>Insumo</th><th className="num">Saldo</th><th className="num">Mínimo</th><th className="num">Custo unit.</th><th>Fornecedor</th><th>Usado em</th><th></th></tr>
          </thead>
          <tbody>
            {list.map((i) => (
              <tr key={i.id} className={i.active ? '' : 'muted'}>
                <td>
                  <strong>{i.name}</strong> {i.perishable && <small className="badge">Perecível</small>} {!i.active && <small className="badge">Inativo</small>}
                </td>
                <td className={`num ${i.low ? 'danger-text' : ''}`}>
                  {i.low && <AlertTriangle size={13} />} {qty(i.stockQty)} {i.unit}
                </td>
                <td className="num">{qty(i.minQty)} {i.unit}</td>
                <td className="num">{money(i.unitCostCents)}/{i.unit}</td>
                <td>{i.supplier ?? '—'}</td>
                <td>{i.usedBy} produto(s)</td>
                <td className="row-actions">
                  <Button size="sm" variant="secondary" onClick={() => setMoving(i)}><ArrowDownUp size={14} /> Movimentar</Button>
                  <Button size="sm" variant="ghost" onClick={() => setHistory(i)}><History size={14} /></Button>
                  <Button size="sm" variant="ghost" onClick={() => setEditing(i)}><Pencil size={14} /></Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editing && <ItemForm item={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => reload(true)} />}
      {moving && <MovementForm item={moving} onClose={() => setMoving(null)} onSaved={() => reload(true)} />}
      {history && <MovementHistory item={history === 'all' ? null : history} onClose={() => setHistory(null)} />}
    </div>
  )
}

function ItemForm({ item, onClose, onSaved }: { item: Item | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({
    name: item?.name ?? '',
    unit: item?.unit ?? 'g',
    minQty: String(item?.minQty ?? 0),
    unitCost: centsToInput(item?.unitCostCents ?? 0),
    supplier: item?.supplier ?? '',
    perishable: item?.perishable ?? false,
    active: item?.active ?? true,
    initialQty: '0',
  })
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    try {
      const body = { name: f.name, unit: f.unit, minQty: Number(f.minQty) || 0, unitCostCents: parseMoney(f.unitCost), supplier: f.supplier || null, perishable: f.perishable, active: f.active }
      if (item) await api(`/v1/admin/inventory/${item.id}`, { method: 'PATCH', body })
      else await api('/v1/admin/inventory', { body: { ...body, initialQty: Number(f.initialQty) || 0 } })
      toast('Insumo salvo.')
      onSaved()
      onClose()
    } catch (e) {
      toastError(e)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title={item ? `Editar ${item.name}` : 'Novo insumo'} onClose={onClose} footer={<Button loading={busy} disabled={!f.name} onClick={save}>Salvar</Button>}>
      <Field label="Nome"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
      <div className="grid-3">
        <Field label="Unidade base"><Select value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })}>{UNITS.map((u) => <option key={u}>{u}</option>)}</Select></Field>
        <Field label="Estoque mínimo"><Input type="number" min={0} step="any" value={f.minQty} onChange={(e) => setF({ ...f, minQty: e.target.value })} /></Field>
        <Field label={`Custo por ${f.unit} (R$)`} hint="Ex.: salmão a R$ 120/kg = 0,12 por g"><Input value={f.unitCost} onChange={(e) => setF({ ...f, unitCost: e.target.value })} inputMode="decimal" /></Field>
      </div>
      {!item && <Field label="Saldo inicial"><Input type="number" min={0} step="any" value={f.initialQty} onChange={(e) => setF({ ...f, initialQty: e.target.value })} /></Field>}
      <Field label="Fornecedor (opcional)"><Input value={f.supplier} onChange={(e) => setF({ ...f, supplier: e.target.value })} /></Field>
      <Toggle checked={f.perishable} onChange={(v) => setF({ ...f, perishable: v })} label="Perecível" description="Destaque para controle de validade e cadeia fria." />
      <Toggle checked={f.active} onChange={(v) => setF({ ...f, active: v })} label="Ativo" />
    </Modal>
  )
}

function MovementForm({ item, onClose, onSaved }: { item: Item; onClose: () => void; onSaved: () => void }) {
  const [type, setType] = useState<'IN' | 'LOSS' | 'INVENTORY' | 'ADJUST'>('IN')
  const [quantity, setQuantity] = useState('')
  const [reason, setReason] = useState('')
  const [unitCost, setUnitCost] = useState('')
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    try {
      const res = await api<{ balance: number }>(`/v1/admin/inventory/${item.id}/movements`, {
        body: { type, quantity: Number(quantity.replace(',', '.')), reason, unitCostCents: type === 'IN' && unitCost ? parseMoney(unitCost) : null },
      })
      toast(`Novo saldo: ${qty(res.balance)} ${item.unit}`)
      onSaved()
      onClose()
    } catch (e) {
      toastError(e)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title={`Movimentar ${item.name}`} onClose={onClose} size="sm" footer={<Button loading={busy} disabled={!quantity || !reason.trim()} onClick={save}>Registrar</Button>}>
      <p className="muted">Saldo atual: <strong>{qty(item.stockQty)} {item.unit}</strong></p>
      <div className="seg full">
        {(['IN', 'LOSS', 'INVENTORY', 'ADJUST'] as const).map((t) => (
          <button key={t} className={type === t ? 'active' : ''} onClick={() => setType(t)}>{MOVE_LABEL[t]}</button>
        ))}
      </div>
      <Field
        label={type === 'INVENTORY' ? `Saldo contado (${item.unit})` : type === 'ADJUST' ? `Ajuste (+/−) em ${item.unit}` : `Quantidade (${item.unit})`}
        hint={type === 'INVENTORY' ? 'O sistema calcula a diferença automaticamente.' : type === 'ADJUST' ? 'Use valor negativo para reduzir.' : undefined}
      >
        <Input value={quantity} onChange={(e) => setQuantity(e.target.value)} inputMode="decimal" autoFocus />
      </Field>
      {type === 'IN' && <Field label={`Custo por ${item.unit} nesta compra (opcional)`} hint="Atualiza o custo médio ponderado."><Input value={unitCost} onChange={(e) => setUnitCost(e.target.value)} inputMode="decimal" /></Field>}
      <Field label="Motivo (obrigatório)">
        <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={type === 'LOSS' ? 'Ex.: vencido, descarte' : type === 'IN' ? 'Ex.: compra NF 123' : 'Ex.: contagem semanal'} maxLength={200} />
      </Field>
    </Modal>
  )
}

function MovementHistory({ item, onClose }: { item: Item | null; onClose: () => void }) {
  const { data } = useAsync(() => api<Movement[]>(`/v1/admin/inventory/movements${item ? `?itemId=${item.id}` : ''}`), [item?.id])
  return (
    <Modal title={item ? `Movimentações — ${item.name}` : 'Movimentações de estoque'} onClose={onClose} size="xl">
      {!data ? <Spinner /> : (
        <div className="table-wrap">
          <table className="table compact">
            <thead><tr><th>Data</th>{!item && <th>Insumo</th>}<th>Tipo</th><th className="num">Qtd.</th><th className="num">Saldo</th><th>Motivo</th><th>Por</th></tr></thead>
            <tbody>
              {data.map((m) => (
                <tr key={m.id}>
                  <td>{dateTime(m.createdAt)}</td>
                  {!item && <td>{m.itemName}</td>}
                  <td>{MOVE_LABEL[m.type] ?? m.type}</td>
                  <td className={`num ${m.quantity < 0 ? 'danger-text' : 'ok-text'}`}>{m.quantity > 0 ? '+' : ''}{qty(m.quantity)} {m.unit}</td>
                  <td className="num">{qty(m.balanceAfter)}</td>
                  <td>{m.reason}{m.orderNumber && ` · ${m.orderNumber}`}</td>
                  <td>{m.userName ?? 'Sistema'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  )
}
