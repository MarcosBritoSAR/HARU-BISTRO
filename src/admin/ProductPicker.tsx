import { Minus, Plus, Search, Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Button, Modal, Spinner, useAsync } from '../components/ui'
import { api } from '../lib/api'
import { money } from '../lib/format'

export type AdminProduct = {
  id: number
  categoryId: number
  name: string
  priceCents: number
  promoPriceCents: number | null
  status: string
  available: boolean
  unavailableReason: string | null
  optionGroups: { id: number; name: string; min: number; max: number; options: { id: number; name: string; priceCents: number; active: boolean }[] }[]
}

export type PickedLine = { key: string; productId: number; name: string; quantity: number; optionIds: number[]; optionNames: string[]; notes: string; unitPriceCents: number }

/** Editor de itens para pedido manual e edição de pedido. */
export function LinesEditor({ lines, onChange }: { lines: PickedLine[]; onChange: (lines: PickedLine[]) => void }) {
  const [picking, setPicking] = useState(false)
  const setQty = (key: string, q: number) => onChange(q <= 0 ? lines.filter((l) => l.key !== key) : lines.map((l) => (l.key === key ? { ...l, quantity: Math.min(50, q) } : l)))
  return (
    <div className="lines-editor">
      {lines.length === 0 && <p className="muted">Nenhum item.</p>}
      {lines.map((l) => (
        <div key={l.key} className="line-row">
          <div className="grow">
            <strong>{l.name}</strong>
            {l.optionNames.length > 0 && <small>{l.optionNames.join(', ')}</small>}
            <input className="input input-sm" placeholder="Observação" value={l.notes} maxLength={200} onChange={(e) => onChange(lines.map((x) => (x.key === l.key ? { ...x, notes: e.target.value } : x)))} />
          </div>
          <div className="quantity-control small">
            <button onClick={() => setQty(l.key, l.quantity - 1)} aria-label="Diminuir">{l.quantity === 1 ? <Trash2 size={13} /> : <Minus size={13} />}</button>
            <span>{l.quantity}</span>
            <button onClick={() => setQty(l.key, l.quantity + 1)} aria-label="Aumentar"><Plus size={13} /></button>
          </div>
          <span className="line-total">{money(l.unitPriceCents * l.quantity)}</span>
        </div>
      ))}
      <Button variant="secondary" size="sm" onClick={() => setPicking(true)}><Plus size={14} /> Adicionar item</Button>
      {picking && <ProductPicker onClose={() => setPicking(false)} onPick={(line) => { onChange([...lines, line]); setPicking(false) }} />}
    </div>
  )
}

function ProductPicker({ onClose, onPick }: { onClose: () => void; onPick: (line: PickedLine) => void }) {
  const { data } = useAsync(() => api<AdminProduct[]>('/v1/admin/products'))
  const [q, setQ] = useState('')
  const [product, setProduct] = useState<AdminProduct | null>(null)
  const [selected, setSelected] = useState<number[]>([])
  const list = useMemo(() => (data ?? []).filter((p) => p.status !== 'HIDDEN' && p.name.toLowerCase().includes(q.toLowerCase())), [data, q])

  const price = (p: AdminProduct) => p.promoPriceCents ?? p.priceCents
  const pick = (p: AdminProduct, optionIds: number[]) => {
    const opts = p.optionGroups.flatMap((g) => g.options).filter((o) => optionIds.includes(o.id))
    onPick({
      key: `${p.id}-${Date.now()}`,
      productId: p.id,
      name: p.name,
      quantity: 1,
      optionIds,
      optionNames: opts.map((o) => o.name),
      notes: '',
      unitPriceCents: price(p) + opts.reduce((s, o) => s + o.priceCents, 0),
    })
  }

  if (product) {
    const missing = product.optionGroups.find((g) => product.optionGroups && selected.filter((id) => g.options.some((o) => o.id === id)).length < g.min)
    return (
      <Modal title={product.name} onClose={() => setProduct(null)} footer={<Button disabled={!!missing} onClick={() => pick(product, selected)}>Adicionar</Button>}>
        {product.optionGroups.map((g) => {
          const count = selected.filter((id) => g.options.some((o) => o.id === id)).length
          return (
            <fieldset key={g.id} className="option-group">
              <legend><span>{g.name}</span><small>{g.min > 0 ? 'Obrigatório' : 'Opcional'} · até {g.max}</small></legend>
              {g.options.filter((o) => o.active).map((o) => {
                const checked = selected.includes(o.id)
                return (
                  <label key={o.id} className={`option-row ${checked ? 'checked' : ''}`}>
                    <input
                      type={g.max === 1 ? 'radio' : 'checkbox'}
                      name={`pg${g.id}`}
                      checked={checked}
                      disabled={!checked && g.max > 1 && count >= g.max}
                      onChange={() =>
                        setSelected((cur) => {
                          const groupIds = g.options.map((x) => x.id)
                          if (g.max === 1) return [...cur.filter((id) => !groupIds.includes(id)), o.id]
                          return checked ? cur.filter((id) => id !== o.id) : [...cur, o.id]
                        })
                      }
                    />
                    <span>{o.name}</span>
                    {o.priceCents > 0 && <em>+ {money(o.priceCents)}</em>}
                  </label>
                )
              })}
            </fieldset>
          )
        })}
        {missing && <p className="form-error">Escolha as opções obrigatórias de “{missing.name}”.</p>}
      </Modal>
    )
  }

  return (
    <Modal title="Adicionar item" onClose={onClose}>
      <label className="search-inline full">
        <Search size={16} />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar produto" autoFocus />
      </label>
      {!data ? (
        <Spinner />
      ) : (
        <ul className="picker-list">
          {list.map((p) => (
            <li key={p.id}>
              <button
                disabled={!p.available}
                onClick={() => {
                  if (p.optionGroups.length) {
                    setSelected(p.optionGroups.filter((g) => g.min === 1 && g.max === 1).map((g) => g.options.find((o) => o.active)?.id).filter((x): x is number => !!x))
                    setProduct(p)
                  } else pick(p, [])
                }}
              >
                <span>{p.name}</span>
                <span>{p.available ? money(price(p)) : p.unavailableReason}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  )
}
