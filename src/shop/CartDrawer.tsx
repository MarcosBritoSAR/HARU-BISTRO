import { AlertTriangle, ChevronRight, Minus, Plus, ShoppingBag, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button, Drawer, Empty } from '../components/ui'
import { api } from '../lib/api'
import { cart, toApiItems, useCart } from '../lib/cart'
import { money } from '../lib/format'
import { navigate } from '../lib/router'
import type { Quote, Storefront } from '../lib/types'

export function CartDrawer({ store, onClose }: { store: Storefront; onClose: () => void }) {
  const { lines, subtotal } = useCart()
  const [quote, setQuote] = useState<Quote | null>(null)

  // Revalida itens críticos ao abrir/alterar o carrinho (RF-021).
  useEffect(() => {
    if (!lines.length) return
    const ctrl = new AbortController()
    const t = setTimeout(() => {
      api<Quote>('/v1/checkout/quote', { body: { items: toApiItems(lines), fulfillment: 'PICKUP' }, signal: ctrl.signal })
        .then(setQuote)
        .catch(() => undefined)
    }, 250)
    return () => {
      clearTimeout(t)
      ctrl.abort()
    }
  }, [lines])

  const lineIssues = (index: number) => quote?.issues.filter((i) => i.lineIndex === index) ?? []
  const priceChanged = quote && quote.lines.length === lines.length && quote.totals.subtotal !== subtotal
  const blocking = quote?.issues.filter((i) => i.lineIndex !== undefined || i.code === 'INSUFFICIENT_STOCK') ?? []

  return (
    <Drawer
      title="Seu carrinho"
      onClose={onClose}
      footer={
        lines.length ? (
          <div className="cart-summary">
            {priceChanged && (
              <p className="notice-inline">
                <AlertTriangle size={15} /> Alguns preços mudaram. O valor atualizado é {money(quote!.totals.subtotal)}.
              </p>
            )}
            <div>
              <span>Subtotal</span>
              <strong>{money(priceChanged ? quote!.totals.subtotal : subtotal)}</strong>
            </div>
            <p className="muted small">Taxa de entrega e cupom são calculados no próximo passo.</p>
            <Button
              size="lg"
              className="full"
              disabled={!store.status.accepting || blocking.length > 0}
              onClick={() => {
                onClose()
                navigate('/checkout')
              }}
            >
              {store.status.accepting ? (
                <>
                  Continuar <ChevronRight size={18} />
                </>
              ) : store.status.open ? (
                'Pedidos pausados no momento'
              ) : (
                'Loja fechada'
              )}
            </Button>
            {blocking.length > 0 && <p className="form-error">Ajuste os itens destacados para continuar.</p>}
          </div>
        ) : undefined
      }
    >
      {!lines.length ? (
        <Empty icon={<ShoppingBag size={28} />} title="Seu carrinho está vazio">
          Escolha seus pratos no cardápio.
        </Empty>
      ) : (
        <div className="cart-items">
          {lines.map((line, index) => {
            const issues = lineIssues(index)
            return (
              <div className={`cart-item ${issues.length ? 'has-issue' : ''}`} key={line.key}>
                {line.imageUrl ? <img src={line.imageUrl} alt="" /> : <div className="img-placeholder small">寿</div>}
                <div className="cart-item-info">
                  <strong>{line.name}</strong>
                  {line.optionNames.length > 0 && <small>{line.optionNames.join(', ')}</small>}
                  {line.notes && <small className="note">Obs.: {line.notes}</small>}
                  <span>{money(line.unitPriceCents * line.quantity)}</span>
                  {issues.map((i) => (
                    <em key={i.code} className="issue">
                      {i.message}
                    </em>
                  ))}
                </div>
                <div className="cart-item-actions">
                  <div className="quantity-control small">
                    <button onClick={() => cart.setQuantity(line.key, line.quantity - 1)} aria-label="Diminuir">
                      {line.quantity === 1 ? <Trash2 size={14} /> : <Minus size={14} />}
                    </button>
                    <span>{line.quantity}</span>
                    <button onClick={() => cart.setQuantity(line.key, line.quantity + 1)} aria-label="Aumentar">
                      <Plus size={14} />
                    </button>
                  </div>
                </div>
              </div>
            )
          })}
          <button className="link-btn danger small" onClick={() => cart.clear()}>
            Esvaziar carrinho
          </button>
        </div>
      )}
    </Drawer>
  )
}
