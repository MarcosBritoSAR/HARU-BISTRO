import { ArrowDown, ArrowUp, Eye, EyeOff, ImagePlus, Pause, Pencil, Play, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { ALLERGENS, WEEKDAYS } from '../../shared/domain'
import { Button, confirmDialog, ErrorBlock, Field, Input, Modal, Select, Spinner, Textarea, toast, toastError, useAsync } from '../components/ui'
import { api } from '../lib/api'
import { centsToInput, money, parseMoney } from '../lib/format'
import { PageHeader } from './shared'

type Category = { id: number; name: string; position: number; visible: number; productCount: number }
type Group = { id?: number; name: string; min: number; max: number; options: { id?: number; name: string; priceCents: number; active: boolean }[] }
type Product = {
  id: number
  categoryId: number
  name: string
  description: string | null
  imageUrl: string | null
  sku: string | null
  priceCents: number
  promoPriceCents: number | null
  promoStartsAt: string | null
  promoEndsAt: string | null
  costCents: number | null
  recipeCostCents: number | null
  tags: string[]
  allergens: string[]
  status: 'ACTIVE' | 'PAUSED' | 'HIDDEN'
  featured: boolean
  position: number
  availableDays: number[]
  availableFrom: string | null
  availableTo: string | null
  serves: number | null
  pieces: number | null
  version: number
  available: boolean
  unavailableReason: string | null
  stockLeft: number | null
  optionGroups: Group[]
  recipe: { inventoryItemId: number; quantity: number; name?: string; unit?: string }[]
}
type InvItem = { id: number; name: string; unit: string; unitCostCents: number; active: boolean }

export function MenuManager() {
  const cats = useAsync(() => api<Category[]>('/v1/admin/categories'))
  const prods = useAsync(() => api<Product[]>('/v1/admin/products'))
  const [editing, setEditing] = useState<Product | 'new' | null>(null)
  const [catFilter, setCatFilter] = useState<number | 'all'>('all')

  const reloadAll = () => {
    void cats.reload(true)
    void prods.reload(true)
  }

  const addCategory = async () => {
    const name = await confirmDialog({ title: 'Nova categoria', reason: 'required', reasonLabel: 'Nome da categoria', confirmLabel: 'Criar' })
    if (!name) return
    try {
      await api('/v1/admin/categories', { body: { name } })
      reloadAll()
    } catch (e) {
      toastError(e)
    }
  }

  const patchCategory = async (c: Category, body: Record<string, unknown>) => {
    try {
      await api(`/v1/admin/categories/${c.id}`, { method: 'PATCH', body })
      reloadAll()
    } catch (e) {
      toastError(e)
    }
  }

  const moveCategory = async (index: number, dir: -1 | 1) => {
    const list = cats.data ?? []
    const a = list[index]
    const b = list[index + dir]
    if (!a || !b) return
    await Promise.all([
      api(`/v1/admin/categories/${a.id}`, { method: 'PATCH', body: { position: b.position === a.position ? b.position + dir : b.position } }),
      api(`/v1/admin/categories/${b.id}`, { method: 'PATCH', body: { position: a.position } }),
    ]).catch(toastError)
    reloadAll()
  }

  const setStatus = async (p: Product, status: Product['status']) => {
    try {
      await api(`/v1/admin/products/${p.id}/status`, { method: 'PATCH', body: { status } })
      toast(status === 'PAUSED' ? `${p.name} pausado.` : status === 'ACTIVE' ? `${p.name} disponível.` : `${p.name} oculto.`)
      void prods.reload(true)
    } catch (e) {
      toastError(e)
    }
  }

  if (cats.error || prods.error) return <ErrorBlock error={cats.error ?? prods.error} onRetry={reloadAll} />
  if (!cats.data || !prods.data) return <Spinner />

  const products = prods.data.filter((p) => catFilter === 'all' || p.categoryId === catFilter)

  return (
    <div>
      <PageHeader
        title="Cardápio"
        subtitle="Alterações de preço e disponibilidade valem para novos pedidos; pedidos existentes mantêm o valor original."
        actions={<Button onClick={() => setEditing('new')}><Plus size={16} /> Novo produto</Button>}
      />
      <div className="menu-layout">
        <aside className="card category-list">
          <div className="card-head">
            <h2 className="card-title">Categorias</h2>
            <button className="icon-btn" onClick={addCategory} aria-label="Nova categoria"><Plus size={17} /></button>
          </div>
          <button className={`cat-row ${catFilter === 'all' ? 'active' : ''}`} onClick={() => setCatFilter('all')}>
            <span>Todos os produtos</span><small>{prods.data.length}</small>
          </button>
          {cats.data.map((c, i) => (
            <div key={c.id} className={`cat-row ${catFilter === c.id ? 'active' : ''} ${c.visible ? '' : 'hidden-cat'}`}>
              <button className="grow text-left" onClick={() => setCatFilter(c.id)}>
                <span>{c.name}</span><small>{c.productCount}</small>
              </button>
              <div className="cat-actions">
                <button className="icon-btn" onClick={() => moveCategory(i, -1)} disabled={i === 0} aria-label="Subir"><ArrowUp size={14} /></button>
                <button className="icon-btn" onClick={() => moveCategory(i, 1)} disabled={i === cats.data!.length - 1} aria-label="Descer"><ArrowDown size={14} /></button>
                <button className="icon-btn" onClick={() => patchCategory(c, { visible: !c.visible })} aria-label={c.visible ? 'Ocultar' : 'Mostrar'}>{c.visible ? <Eye size={14} /> : <EyeOff size={14} />}</button>
                <button
                  className="icon-btn"
                  aria-label="Renomear"
                  onClick={async () => {
                    const name = await confirmDialog({ title: 'Renomear categoria', reason: 'required', reasonLabel: 'Novo nome', confirmLabel: 'Salvar' })
                    if (name) void patchCategory(c, { name })
                  }}
                >
                  <Pencil size={14} />
                </button>
                {c.productCount === 0 && (
                  <button className="icon-btn" aria-label="Excluir" onClick={async () => { await api(`/v1/admin/categories/${c.id}`, { method: 'DELETE' }).catch(toastError); reloadAll() }}>
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
            </div>
          ))}
        </aside>

        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr><th>Produto</th><th>Categoria</th><th className="num">Preço</th><th className="num">Custo (ficha)</th><th>Disponibilidade</th><th></th></tr>
            </thead>
            <tbody>
              {products.map((p) => {
                const cost = p.recipeCostCents ?? p.costCents
                const price = p.promoPriceCents ?? p.priceCents
                return (
                  <tr key={p.id}>
                    <td>
                      <div className="product-cell">
                        {p.imageUrl ? <img src={p.imageUrl} alt="" /> : <div className="img-placeholder tiny">寿</div>}
                        <div>
                          <strong>{p.name}</strong>
                          {p.featured && <small className="badge">Destaque</small>}
                          {p.optionGroups.length > 0 && <small className="muted"> · {p.optionGroups.length} grupo(s) de adicionais</small>}
                        </div>
                      </div>
                    </td>
                    <td>{cats.data!.find((c) => c.id === p.categoryId)?.name}</td>
                    <td className="num">
                      {p.promoPriceCents ? <><s className="muted small">{money(p.priceCents)}</s> {money(p.promoPriceCents)}</> : money(p.priceCents)}
                    </td>
                    <td className="num">
                      {cost != null ? <>{money(cost)} <small className="muted">({Math.round((cost / price) * 100)}%)</small></> : <span className="muted">—</span>}
                    </td>
                    <td>
                      <span className={`badge ${p.status === 'ACTIVE' ? (p.available ? 'ok' : 'warn') : p.status === 'PAUSED' ? 'warn' : ''}`}>
                        {p.status === 'HIDDEN' ? 'Oculto' : p.status === 'PAUSED' ? 'Pausado' : p.available ? 'Disponível' : p.unavailableReason}
                      </span>
                      {p.stockLeft != null && p.stockLeft <= 10 && p.status === 'ACTIVE' && <small className="muted"> · estoque p/ {p.stockLeft}</small>}
                    </td>
                    <td className="row-actions">
                      {p.status === 'ACTIVE' ? (
                        <Button size="sm" variant="ghost" onClick={() => setStatus(p, 'PAUSED')}><Pause size={14} /> Pausar</Button>
                      ) : (
                        <Button size="sm" variant="ghost" onClick={() => setStatus(p, 'ACTIVE')}><Play size={14} /> Ativar</Button>
                      )}
                      <Button size="sm" variant="secondary" onClick={() => setEditing(p)}><Pencil size={14} /> Editar</Button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>
      {editing && <ProductForm product={editing === 'new' ? null : editing} categories={cats.data} defaultCategory={catFilter === 'all' ? cats.data[0]?.id : catFilter} onClose={() => setEditing(null)} onSaved={reloadAll} />}
    </div>
  )
}

function ProductForm({ product, categories, defaultCategory, onClose, onSaved }: { product: Product | null; categories: Category[]; defaultCategory?: number; onClose: () => void; onSaved: () => void }) {
  const inventory = useAsync(() => api<InvItem[]>('/v1/admin/inventory').catch(() => [] as InvItem[]))
  const [f, setF] = useState(() => ({
    categoryId: product?.categoryId ?? defaultCategory ?? categories[0]?.id ?? 0,
    name: product?.name ?? '',
    description: product?.description ?? '',
    imageUrl: product?.imageUrl ?? '',
    sku: product?.sku ?? '',
    price: centsToInput(product?.priceCents),
    promoPrice: centsToInput(product?.promoPriceCents),
    promoEndsAt: product?.promoEndsAt ? product.promoEndsAt.slice(0, 10) : '',
    cost: centsToInput(product?.costCents),
    tags: (product?.tags ?? []).join(', '),
    allergens: product?.allergens ?? [],
    status: product?.status ?? 'ACTIVE',
    featured: product?.featured ?? false,
    position: product?.position ?? 0,
    availableDays: product?.availableDays ?? [0, 1, 2, 3, 4, 5, 6],
    availableFrom: product?.availableFrom ?? '',
    availableTo: product?.availableTo ?? '',
    serves: product?.serves ? String(product.serves) : '',
    pieces: product?.pieces ? String(product.pieces) : '',
  }))
  const [groups, setGroups] = useState<Group[]>(product?.optionGroups ?? [])
  const [recipe, setRecipe] = useState(product?.recipe ?? [])
  const [busy, setBusy] = useState(false)
  const [uploading, setUploading] = useState(false)
  const set = (patch: Partial<typeof f>) => setF((cur) => ({ ...cur, ...patch }))

  const upload = async (file: File) => {
    if (file.size > 2.5 * 1024 * 1024) return toast('Imagem muito grande (máx. 2,5 MB).', 'error')
    setUploading(true)
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const r = new FileReader()
        r.onload = () => resolve(String(r.result))
        r.onerror = reject
        r.readAsDataURL(file)
      })
      const res = await api<{ url: string }>('/v1/admin/uploads', { body: { filename: file.name, dataUrl } })
      set({ imageUrl: res.url })
    } catch (e) {
      toastError(e)
    } finally {
      setUploading(false)
    }
  }

  const recipeCost = recipe.reduce((s, r) => s + r.quantity * (inventory.data?.find((i) => i.id === r.inventoryItemId)?.unitCostCents ?? 0), 0)

  const save = async () => {
    setBusy(true)
    try {
      const body = {
        categoryId: Number(f.categoryId),
        name: f.name,
        description: f.description || null,
        imageUrl: f.imageUrl || null,
        sku: f.sku || null,
        priceCents: parseMoney(f.price),
        promoPriceCents: f.promoPrice ? parseMoney(f.promoPrice) : null,
        promoEndsAt: f.promoPrice && f.promoEndsAt ? new Date(`${f.promoEndsAt}T23:59:59`).toISOString() : null,
        costCents: f.cost ? parseMoney(f.cost) : null,
        tags: f.tags.split(',').map((t) => t.trim()).filter(Boolean),
        allergens: f.allergens,
        status: f.status,
        featured: f.featured,
        position: Number(f.position) || 0,
        availableDays: f.availableDays,
        availableFrom: f.availableFrom || null,
        availableTo: f.availableTo || null,
        serves: f.serves ? Number(f.serves) : null,
        pieces: f.pieces ? Number(f.pieces) : null,
        optionGroups: groups,
        recipe: recipe.filter((r) => r.inventoryItemId && r.quantity > 0).map((r) => ({ inventoryItemId: r.inventoryItemId, quantity: r.quantity })),
        ...(product ? { version: product.version } : {}),
      }
      if (product) await api(`/v1/admin/products/${product.id}`, { method: 'PUT', body })
      else await api('/v1/admin/products', { body })
      toast('Produto salvo.')
      onSaved()
      onClose()
    } catch (e) {
      toastError(e)
    } finally {
      setBusy(false)
    }
  }

  const archive = async () => {
    if (!product) return
    const ok = await confirmDialog({ title: `Arquivar ${product.name}?`, message: 'O produto sai do cardápio. Pedidos antigos continuam com o histórico.', danger: true, confirmLabel: 'Arquivar' })
    if (ok === null) return
    await api(`/v1/admin/products/${product.id}`, { method: 'DELETE' }).catch(toastError)
    onSaved()
    onClose()
  }

  const updateGroup = (gi: number, patch: Partial<Group>) => setGroups((gs) => gs.map((g, i) => (i === gi ? { ...g, ...patch } : g)))

  return (
    <Modal
      title={product ? `Editar ${product.name}` : 'Novo produto'}
      onClose={onClose}
      size="xl"
      footer={
        <>
          {product && <Button variant="ghost" className="danger-text" onClick={archive}><Trash2 size={15} /> Arquivar</Button>}
          <div className="grow" />
          <Button variant="ghost" onClick={onClose}>Cancelar</Button>
          <Button loading={busy} onClick={save} disabled={!f.name.trim() || !f.price}>Salvar produto</Button>
        </>
      }
    >
      <div className="form-cols">
        <div>
          <h3 className="section-title">Informações</h3>
          <Field label="Nome"><Input value={f.name} onChange={(e) => set({ name: e.target.value })} maxLength={80} /></Field>
          <Field label="Descrição"><Textarea rows={3} value={f.description} onChange={(e) => set({ description: e.target.value })} maxLength={500} /></Field>
          <div className="grid-3">
            <Field label="Categoria">
              <Select value={f.categoryId} onChange={(e) => set({ categoryId: Number(e.target.value) })}>
                {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </Field>
            <Field label="Código interno"><Input value={f.sku} onChange={(e) => set({ sku: e.target.value })} maxLength={40} /></Field>
            <Field label="Ordem"><Input type="number" min={0} value={f.position} onChange={(e) => set({ position: Number(e.target.value) })} /></Field>
          </div>
          <div className="grid-3">
            <Field label="Preço (R$)"><Input value={f.price} onChange={(e) => set({ price: e.target.value })} inputMode="decimal" placeholder="0,00" /></Field>
            <Field label="Peças"><Input type="number" min={1} value={f.pieces} onChange={(e) => set({ pieces: e.target.value })} /></Field>
            <Field label="Serve (pessoas)"><Input type="number" min={1} value={f.serves} onChange={(e) => set({ serves: e.target.value })} /></Field>
          </div>
          <div className="grid-3">
            <Field label="Preço promocional" hint="Vazio = sem promoção"><Input value={f.promoPrice} onChange={(e) => set({ promoPrice: e.target.value })} inputMode="decimal" /></Field>
            <Field label="Promoção até"><Input type="date" value={f.promoEndsAt} onChange={(e) => set({ promoEndsAt: e.target.value })} /></Field>
            <Field label="Custo manual (R$)" hint="Usado se não houver ficha técnica"><Input value={f.cost} onChange={(e) => set({ cost: e.target.value })} inputMode="decimal" /></Field>
          </div>
          <Field label="Etiquetas (separadas por vírgula)" hint="A primeira aparece no cardápio. Ex.: Mais pedido, Novidade"><Input value={f.tags} onChange={(e) => set({ tags: e.target.value })} /></Field>
          <Field label="Alergênicos declarados">
            <div className="chip-row">
              {ALLERGENS.map((a) => (
                <button key={a} type="button" className={`chip ${f.allergens.includes(a) ? 'active' : ''}`} onClick={() => set({ allergens: f.allergens.includes(a) ? f.allergens.filter((x) => x !== a) : [...f.allergens, a] })}>
                  {a}
                </button>
              ))}
            </div>
          </Field>
          <h3 className="section-title">Foto</h3>
          <div className="image-field">
            {f.imageUrl ? <img src={f.imageUrl} alt="" /> : <div className="img-placeholder">寿</div>}
            <div className="grow">
              <Field label="URL da imagem"><Input value={f.imageUrl} onChange={(e) => set({ imageUrl: e.target.value })} /></Field>
              <label className="btn btn-secondary btn-sm">
                <ImagePlus size={15} /> {uploading ? 'Enviando…' : 'Enviar arquivo'}
                <input type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
              </label>
            </div>
          </div>
        </div>

        <div>
          <h3 className="section-title">Disponibilidade</h3>
          <div className="grid-2">
            <Field label="Status">
              <Select value={f.status} onChange={(e) => set({ status: e.target.value as Product['status'] })}>
                <option value="ACTIVE">Ativo</option>
                <option value="PAUSED">Pausado (aparece como indisponível)</option>
                <option value="HIDDEN">Oculto</option>
              </Select>
            </Field>
            <label className="check mt">
              <input type="checkbox" checked={f.featured} onChange={(e) => set({ featured: e.target.checked })} /> Destaque na página inicial
            </label>
          </div>
          <Field label="Dias disponíveis">
            <div className="chip-row">
              {WEEKDAYS.map((d, i) => (
                <button key={d} type="button" className={`chip ${f.availableDays.includes(i) ? 'active' : ''}`} onClick={() => set({ availableDays: f.availableDays.includes(i) ? f.availableDays.filter((x) => x !== i) : [...f.availableDays, i].sort() })}>
                  {d.slice(0, 3)}
                </button>
              ))}
            </div>
          </Field>
          <div className="grid-2">
            <Field label="Disponível a partir de" hint="Opcional (ex.: almoço)"><Input type="time" value={f.availableFrom} onChange={(e) => set({ availableFrom: e.target.value })} /></Field>
            <Field label="Até"><Input type="time" value={f.availableTo} onChange={(e) => set({ availableTo: e.target.value })} /></Field>
          </div>

          <h3 className="section-title">Adicionais e escolhas</h3>
          {groups.map((g, gi) => (
            <div key={gi} className="group-editor">
              <div className="grid-group">
                <Field label="Grupo"><Input value={g.name} onChange={(e) => updateGroup(gi, { name: e.target.value })} placeholder="Ex.: Molhos" /></Field>
                <Field label="Mín."><Input type="number" min={0} value={g.min} onChange={(e) => updateGroup(gi, { min: Number(e.target.value) })} /></Field>
                <Field label="Máx."><Input type="number" min={1} value={g.max} onChange={(e) => updateGroup(gi, { max: Number(e.target.value) })} /></Field>
                <button className="icon-btn" aria-label="Remover grupo" onClick={() => setGroups(groups.filter((_, i) => i !== gi))}><Trash2 size={15} /></button>
              </div>
              {g.options.map((o, oi) => (
                <div key={oi} className="option-editor">
                  <Input value={o.name} placeholder="Opção" onChange={(e) => updateGroup(gi, { options: g.options.map((x, i) => (i === oi ? { ...x, name: e.target.value } : x)) })} />
                  <Input value={centsToInput(o.priceCents)} placeholder="0,00" inputMode="decimal" onChange={(e) => updateGroup(gi, { options: g.options.map((x, i) => (i === oi ? { ...x, priceCents: parseMoney(e.target.value) } : x)) })} />
                  <label className="check small"><input type="checkbox" checked={o.active} onChange={(e) => updateGroup(gi, { options: g.options.map((x, i) => (i === oi ? { ...x, active: e.target.checked } : x)) })} /> ativa</label>
                  <button className="icon-btn" aria-label="Remover opção" onClick={() => updateGroup(gi, { options: g.options.filter((_, i) => i !== oi) })}><Trash2 size={14} /></button>
                </div>
              ))}
              <button className="link-btn small" onClick={() => updateGroup(gi, { options: [...g.options, { name: '', priceCents: 0, active: true }] })}>+ opção</button>
            </div>
          ))}
          <Button variant="secondary" size="sm" onClick={() => setGroups([...groups, { name: '', min: 0, max: 1, options: [{ name: '', priceCents: 0, active: true }] }])}><Plus size={14} /> Grupo de adicionais</Button>

          <h3 className="section-title">Ficha técnica (baixa de estoque)</h3>
          <p className="muted small">Quantidade de cada insumo consumida por unidade vendida. Custo teórico: <strong>{money(Math.round(recipeCost))}</strong></p>
          {recipe.map((r, ri) => {
            const item = inventory.data?.find((i) => i.id === r.inventoryItemId)
            return (
              <div key={ri} className="option-editor">
                <Select value={r.inventoryItemId} onChange={(e) => setRecipe(recipe.map((x, i) => (i === ri ? { ...x, inventoryItemId: Number(e.target.value) } : x)))}>
                  <option value={0}>Selecione o insumo</option>
                  {inventory.data?.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
                </Select>
                <Input type="number" min={0} step="any" value={r.quantity} onChange={(e) => setRecipe(recipe.map((x, i) => (i === ri ? { ...x, quantity: Number(e.target.value) } : x)))} />
                <span className="muted small">{item?.unit}</span>
                <button className="icon-btn" aria-label="Remover insumo" onClick={() => setRecipe(recipe.filter((_, i) => i !== ri))}><Trash2 size={14} /></button>
              </div>
            )
          })}
          <Button variant="secondary" size="sm" onClick={() => setRecipe([...recipe, { inventoryItemId: 0, quantity: 1 }])}><Plus size={14} /> Insumo</Button>
        </div>
      </div>
    </Modal>
  )
}
