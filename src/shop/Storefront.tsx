import { ChevronRight, Clock3, Info, MapPin, Minus, Plus, Search, ShoppingBag, Store as StoreIcon, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { WEEKDAYS } from '../../shared/domain'
import { Button, ErrorBlock, Modal, Spinner } from '../components/ui'
import { cart, useCart } from '../lib/cart'
import { money } from '../lib/format'
import type { CatalogProduct, Storefront as StoreT } from '../lib/types'
import { CartDrawer } from './CartDrawer'
import { nextOpenLabel, ShopHeader } from './ShopHeader'
import { useStorefront } from './useStore'

export function Storefront() {
  const { store, catalog, error, reload } = useStorefront()
  const { count, subtotal } = useCart()
  const [activeCategory, setActiveCategory] = useState<number | 'all'>('all')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<CatalogProduct | null>(null)
  const [cartOpen, setCartOpen] = useState(false)
  const [infoOpen, setInfoOpen] = useState(false)

  const products = useMemo(() => {
    if (!catalog) return []
    const q = query.trim().toLowerCase()
    return catalog.products.filter((p) => {
      const inCategory = activeCategory === 'all' || p.categoryId === activeCategory
      const matches = !q || p.name.toLowerCase().includes(q) || (p.description ?? '').toLowerCase().includes(q)
      return inCategory && matches
    })
  }, [catalog, activeCategory, query])

  const grouped = useMemo(() => {
    if (!catalog) return []
    if (activeCategory !== 'all' || query) return [{ id: 0, name: '', items: products }]
    const featured = catalog.products.filter((p) => p.featured)
    return [
      ...(featured.length ? [{ id: -1, name: 'Destaques', items: featured }] : []),
      ...catalog.categories.map((c) => ({ id: c.id, name: c.name, items: products.filter((p) => p.categoryId === c.id) })),
    ].filter((g) => g.items.length)
  }, [catalog, products, activeCategory, query])

  if (error && !store) return <div className="page-center"><ErrorBlock error={error} onRetry={reload} /></div>
  if (!store || !catalog) return <div className="page-center"><Spinner label="Carregando cardápio…" /></div>

  const canOrder = store.status.accepting

  return (
    <div className="app-shell">
      <ShopHeader store={store} />
      <main>
        <section className="hero">
          <div className="hero-copy">
            <span className="eyebrow">DELIVERY &amp; RETIRADA</span>
            <h1>{store.name}</h1>
            <p>{store.tagline}</p>
            <button onClick={() => document.getElementById('cardapio')?.scrollIntoView({ behavior: 'smooth' })}>
              Ver cardápio
              <ChevronRight size={18} />
            </button>
          </div>
          <div className="hero-image" style={store.heroImageUrl ? { backgroundImage: `url(${store.heroImageUrl})` } : undefined} />
        </section>

        {!store.status.open && (
          <div className="notice notice-closed" role="status">
            <Clock3 size={18} />
            <div>
              <strong>Estamos fechados agora.</strong>{' '}
              {store.status.nextOpenAt ? `Abrimos ${nextOpenLabel(store.status.nextOpenAt, store.timezone)}.` : ''} Você pode ver o cardápio, mas o checkout está desativado.
            </div>
          </div>
        )}
        {store.status.open && !store.status.accepting && (
          <div className="notice notice-paused" role="status">
            <Info size={18} />
            <div>
              <strong>Pedidos pausados temporariamente.</strong> {store.status.reason}
            </div>
          </div>
        )}

        <section className="delivery-strip">
          <div>
            <div className="strip-icon"><MapPin size={18} /></div>
            <div>
              <small>ENTREGA</small>
              <strong>{store.deliveryEnabled ? `${store.estimate.deliveryMin}–${store.estimate.deliveryMax} min` : 'Indisponível'}</strong>
            </div>
          </div>
          <div>
            <div className="strip-icon"><StoreIcon size={18} /></div>
            <div>
              <small>RETIRADA</small>
              <strong>{store.pickupEnabled ? `${store.estimate.pickupMin}–${store.estimate.pickupMax} min` : 'Indisponível'}</strong>
            </div>
          </div>
          <button onClick={() => setInfoOpen(true)}>
            Horários e info <ChevronRight size={16} />
          </button>
        </section>

        <section className="catalog" id="cardapio">
          <div className="catalog-heading">
            <div>
              <span className="eyebrow">NOSSAS OPÇÕES</span>
              <h2>Cardápio</h2>
            </div>
            <label className="search-box">
              <Search size={18} />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar no cardápio" aria-label="Buscar no cardápio" />
              {query && (
                <button onClick={() => setQuery('')} aria-label="Limpar busca">
                  <X size={16} />
                </button>
              )}
            </label>
          </div>

          <nav className="category-tabs" aria-label="Categorias">
            <button className={activeCategory === 'all' ? 'active' : ''} onClick={() => setActiveCategory('all')}>
              Tudo
            </button>
            {catalog.categories.map((c) => (
              <button key={c.id} className={activeCategory === c.id ? 'active' : ''} onClick={() => setActiveCategory(c.id)}>
                {c.name}
              </button>
            ))}
          </nav>

          {grouped.length === 0 && <p className="muted center">Nenhum item encontrado.</p>}
          {grouped.map((group) => (
            <div key={group.id} className="catalog-group">
              {group.name && <h3 className="group-title">{group.name}</h3>}
              <div className="product-grid">
                {group.items.map((product) => (
                  <ProductCard key={`${group.id}-${product.id}`} product={product} onOpen={() => setSelected(product)} />
                ))}
              </div>
            </div>
          ))}
        </section>
        <footer className="shop-footer">
          <div>
            <strong>{store.name}</strong>
            <span>{store.address}</span>
            {store.phone && <span>Telefone: {store.phone}</span>}
          </div>
          <div className="footer-links">
            <a href="/conta">Minha conta</a>
            <button className="link-btn" onClick={() => setInfoOpen(true)}>Horários e políticas</button>
            <a href="/admin">Área da equipe</a>
          </div>
        </footer>
      </main>

      {count > 0 && (
        <button className="floating-cart" onClick={() => setCartOpen(true)}>
          <span className="cart-count">{count}</span>
          <strong>Ver carrinho</strong>
          <strong>{money(subtotal)}</strong>
        </button>
      )}

      {selected && <ProductModal product={selected} canOrder={canOrder} onClose={() => setSelected(null)} onAdded={() => setSelected(null)} />}
      {cartOpen && <CartDrawer store={store} onClose={() => setCartOpen(false)} />}
      {infoOpen && <StoreInfo store={store} onClose={() => setInfoOpen(false)} />}
    </div>
  )
}

function ProductCard({ product, onOpen }: { product: CatalogProduct; onOpen: () => void }) {
  const { lines } = useCart()
  const inCart = lines.filter((l) => l.productId === product.id).reduce((s, l) => s + l.quantity, 0)
  const simple = product.optionGroups.length === 0
  const line = simple ? lines.find((l) => l.productId === product.id && !l.notes) : undefined
  return (
    <article className={`product-card ${product.available ? '' : 'unavailable'}`}>
      <button className="product-image" onClick={onOpen} aria-label={`Ver detalhes de ${product.name}`}>
        {product.imageUrl ? <img src={product.imageUrl} alt="" loading="lazy" /> : <div className="img-placeholder">寿</div>}
        {product.tags[0] && <span className="product-tag">{product.tags[0]}</span>}
        {!product.available && <span className="product-unavailable">{product.unavailableReason ?? 'Indisponível'}</span>}
      </button>
      <div className="product-content">
        <h3>
          <button className="link-btn" onClick={onOpen}>{product.name}</button>
        </h3>
        <p>{product.description}</p>
        {product.stockLeft != null && product.available && <small className="stock-warn">Restam {product.stockLeft}</small>}
        <div className="product-footer">
          <div className="price">
            {product.originalPriceCents && <s>{money(product.originalPriceCents)}</s>}
            <strong>{money(product.priceCents)}</strong>
          </div>
          {!product.available ? null : line ? (
            <div className="quantity-control">
              <button onClick={() => cart.setQuantity(line.key, line.quantity - 1)} aria-label="Remover um"><Minus size={15} /></button>
              <span aria-live="polite">{line.quantity}</span>
              <button onClick={() => cart.setQuantity(line.key, line.quantity + 1)} aria-label="Adicionar um"><Plus size={15} /></button>
            </div>
          ) : (
            <button
              className="add-button"
              onClick={() =>
                simple
                  ? cart.add({ productId: product.id, name: product.name, imageUrl: product.imageUrl, unitPriceCents: product.priceCents, optionIds: [], optionNames: [], notes: '', quantity: 1 })
                  : onOpen()
              }
            >
              <Plus size={17} /> {simple ? 'Adicionar' : inCart ? `Escolher (${inCart})` : 'Escolher'}
            </button>
          )}
        </div>
      </div>
    </article>
  )
}

function ProductModal({ product, canOrder, onClose, onAdded }: { product: CatalogProduct; canOrder: boolean; onClose: () => void; onAdded: () => void }) {
  const [quantity, setQuantity] = useState(1)
  const [selected, setSelected] = useState<Record<number, number[]>>({})
  const [notes, setNotes] = useState('')
  const [touched, setTouched] = useState(false)

  useEffect(() => {
    // Pré-seleciona grupos obrigatórios de escolha única com uma opção.
    const initial: Record<number, number[]> = {}
    for (const g of product.optionGroups) if (g.min === 1 && g.max === 1 && g.options[0]) initial[g.id] = [g.options[0].id]
    setSelected(initial)
  }, [product])

  const toggle = (groupId: number, optionId: number, max: number) => {
    setSelected((cur) => {
      const list = cur[groupId] ?? []
      if (max === 1) return { ...cur, [groupId]: list.includes(optionId) ? [] : [optionId] }
      if (list.includes(optionId)) return { ...cur, [groupId]: list.filter((id) => id !== optionId) }
      if (list.length >= max) return cur
      return { ...cur, [groupId]: [...list, optionId] }
    })
  }

  const errors = product.optionGroups
    .filter((g) => (selected[g.id]?.length ?? 0) < g.min)
    .map((g) => `Escolha ${g.min > 1 ? `ao menos ${g.min}` : 'uma opção'} em "${g.name}"`)
  const optionIds = Object.values(selected).flat()
  const options = product.optionGroups.flatMap((g) => g.options.filter((o) => optionIds.includes(o.id)))
  const unit = product.priceCents + options.reduce((s, o) => s + o.priceCents, 0)

  const add = () => {
    setTouched(true)
    if (errors.length) return
    cart.add({
      productId: product.id,
      name: product.name,
      imageUrl: product.imageUrl,
      unitPriceCents: unit,
      optionIds,
      optionNames: options.map((o) => o.name),
      notes: notes.trim(),
      quantity,
    })
    onAdded()
  }

  return (
    <Modal title={product.name} onClose={onClose} size="lg">
      <div className="product-detail">
        {product.imageUrl && <img className="product-detail-img" src={product.imageUrl} alt="" />}
        <div className="product-detail-info">
          <p>{product.description}</p>
          <div className="product-meta">
            {product.pieces && <span>{product.pieces} peças</span>}
            {product.serves && <span>Serve {product.serves}</span>}
          </div>
          {product.allergens.length > 0 && (
            <p className="allergens">
              <strong>Alergênicos declarados:</strong> {product.allergens.join(', ')}.
            </p>
          )}
          <div className="price big">
            {product.originalPriceCents && <s>{money(product.originalPriceCents)}</s>}
            <strong>{money(product.priceCents)}</strong>
          </div>
        </div>
      </div>

      {product.optionGroups.map((g) => {
        const count = selected[g.id]?.length ?? 0
        const invalid = touched && count < g.min
        return (
          <fieldset key={g.id} className={`option-group ${invalid ? 'invalid' : ''}`}>
            <legend>
              <span>{g.name}</span>
              <small>
                {g.min > 0 ? <b className="required">Obrigatório</b> : 'Opcional'} · {g.max === 1 ? 'escolha 1' : `até ${g.max}`}
              </small>
            </legend>
            {g.options.map((o) => {
              const checked = selected[g.id]?.includes(o.id) ?? false
              const disabled = !checked && g.max > 1 && count >= g.max
              return (
                <label key={o.id} className={`option-row ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''}`}>
                  <input type={g.max === 1 ? 'radio' : 'checkbox'} name={`g${g.id}`} checked={checked} disabled={disabled} onChange={() => toggle(g.id, o.id, g.max)} />
                  <span>{o.name}</span>
                  {o.priceCents > 0 && <em>+ {money(o.priceCents)}</em>}
                </label>
              )
            })}
          </fieldset>
        )
      })}

      <label className="field">
        <span className="field-label">Observação para a cozinha</span>
        <textarea className="input" maxLength={200} rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Ex.: sem cebolinha, molho à parte…" />
        <span className="field-msg">Observações não alteram preço nem alergênicos. Para alergias, fale com a loja.</span>
      </label>

      {touched && errors.length > 0 && <p className="form-error" role="alert">{errors[0]}.</p>}

      <div className="product-actions">
        <div className="quantity-control">
          <button onClick={() => setQuantity((q) => Math.max(1, q - 1))} aria-label="Diminuir quantidade"><Minus size={15} /></button>
          <span>{quantity}</span>
          <button onClick={() => setQuantity((q) => Math.min(50, q + 1))} aria-label="Aumentar quantidade"><Plus size={15} /></button>
        </div>
        <Button size="lg" onClick={add} disabled={!product.available} className="grow">
          <ShoppingBag size={18} />
          {product.available ? `Adicionar · ${money(unit * quantity)}` : product.unavailableReason ?? 'Indisponível'}
        </Button>
      </div>
      {!canOrder && product.available && <p className="muted small center">A loja não está aceitando pedidos agora, mas você pode montar o carrinho.</p>}
    </Modal>
  )
}

function StoreInfo({ store, onClose }: { store: StoreT; onClose: () => void }) {
  const byDay = WEEKDAYS.map((name, i) => ({ name, windows: store.hours.filter((h) => h.weekday === i) }))
  return (
    <Modal title="Horários e informações" onClose={onClose}>
      <h3 className="section-title">Horário de funcionamento</h3>
      <table className="hours-table">
        <tbody>
          {byDay.map((d) => (
            <tr key={d.name}>
              <th>{d.name}</th>
              <td>{d.windows.length ? d.windows.map((w) => `${w.opens}–${w.closes}`).join(' · ') : 'Fechado'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <h3 className="section-title">Endereço para retirada</h3>
      <p>{store.address}</p>
      {store.minOrderCents > 0 && <p>Pedido mínimo: {money(store.minOrderCents)}.</p>}
      {store.cancellationPolicy && (
        <>
          <h3 className="section-title">Política de cancelamento</h3>
          <p>{store.cancellationPolicy}</p>
        </>
      )}
      <h3 className="section-title">Privacidade</h3>
      <p>
        Usamos seu nome, telefone e endereço apenas para preparar, entregar e comunicar o andamento do pedido. Mensagens promocionais só com seu
        consentimento, que pode ser retirado a qualquer momento em “Minha conta”. Versão do texto: {store.privacyTextVersion}.
      </p>
    </Modal>
  )
}
