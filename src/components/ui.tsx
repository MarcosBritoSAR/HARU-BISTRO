import { X } from 'lucide-react'
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react'
import { errorMessage } from '../lib/api'

// ---------- Toasts ----------
type Toast = { id: number; message: string; tone: 'success' | 'error' | 'info' }
let toasts: Toast[] = []
const toastListeners = new Set<() => void>()
let toastSeq = 0
export function toast(message: string, tone: Toast['tone'] = 'success') {
  const id = ++toastSeq
  toasts = [...toasts, { id, message, tone }]
  toastListeners.forEach((l) => l())
  setTimeout(() => {
    toasts = toasts.filter((t) => t.id !== id)
    toastListeners.forEach((l) => l())
  }, tone === 'error' ? 6000 : 3500)
}
export const toastError = (error: unknown) => toast(errorMessage(error), 'error')

export function Toaster() {
  const list = useSyncExternalStore(
    (l) => {
      toastListeners.add(l)
      return () => toastListeners.delete(l)
    },
    () => toasts,
  )
  return (
    <div className="toaster" role="status" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} className={`toast toast-${t.tone}`}>
          {t.message}
        </div>
      ))}
    </div>
  )
}

// ---------- Modal / Drawer ----------
function useEscape(onClose: () => void) {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', handler)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      window.removeEventListener('keydown', handler)
      document.body.style.overflow = prev
    }
  }, [onClose])
}

export function Modal({
  title,
  onClose,
  children,
  footer,
  size = 'md',
}: {
  title: ReactNode
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  size?: 'sm' | 'md' | 'lg' | 'xl'
}) {
  useEscape(onClose)
  const titleId = useId()
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('input, textarea, select, button:not(.modal-close)')?.focus()
  }, [])
  return (
    <div className="ui-overlay" onMouseDown={onClose}>
      <div ref={ref} className={`ui-modal ui-modal-${size}`} role="dialog" aria-modal="true" aria-labelledby={titleId} onMouseDown={(e) => e.stopPropagation()}>
        <header className="ui-modal-header">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="icon-btn modal-close" onClick={onClose} aria-label="Fechar">
            <X size={18} />
          </button>
        </header>
        <div className="ui-modal-body">{children}</div>
        {footer && <footer className="ui-modal-footer">{footer}</footer>}
      </div>
    </div>
  )
}

export function Drawer({ title, onClose, children, footer }: { title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  useEscape(onClose)
  return (
    <div className="ui-overlay ui-overlay-right" onMouseDown={onClose}>
      <aside className="ui-drawer" role="dialog" aria-modal="true" onMouseDown={(e) => e.stopPropagation()}>
        <header className="ui-modal-header">
          <h2>{title}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Fechar">
            <X size={18} />
          </button>
        </header>
        <div className="ui-drawer-body">{children}</div>
        {footer && <footer className="ui-modal-footer">{footer}</footer>}
      </aside>
    </div>
  )
}

// ---------- Confirmação (com motivo opcional/obrigatório) ----------
type ConfirmOptions = {
  title: string
  message?: ReactNode
  confirmLabel?: string
  danger?: boolean
  reason?: 'required' | 'optional'
  reasonLabel?: string
  reasonOptions?: string[]
}
type ConfirmState = ConfirmOptions & { resolve: (value: string | null) => void }
let confirmState: ConfirmState | null = null
const confirmListeners = new Set<() => void>()
/** Abre diálogo de confirmação. Retorna o motivo (ou '' sem motivo) se confirmado; null se cancelado. */
export function confirmDialog(opts: ConfirmOptions) {
  return new Promise<string | null>((resolve) => {
    confirmState = { ...opts, resolve }
    confirmListeners.forEach((l) => l())
  })
}
export function ConfirmHost() {
  const state = useSyncExternalStore(
    (l) => {
      confirmListeners.add(l)
      return () => confirmListeners.delete(l)
    },
    () => confirmState,
  )
  const [reason, setReason] = useState('')
  const close = useCallback((value: string | null) => {
    confirmState?.resolve(value)
    confirmState = null
    setReason('')
    confirmListeners.forEach((l) => l())
  }, [])
  if (!state) return null
  const needs = state.reason === 'required' && !reason.trim()
  return (
    <Modal
      title={state.title}
      onClose={() => close(null)}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={() => close(null)}>
            Voltar
          </Button>
          <Button variant={state.danger ? 'danger' : 'primary'} disabled={needs} onClick={() => close(reason.trim())}>
            {state.confirmLabel ?? 'Confirmar'}
          </Button>
        </>
      }
    >
      {state.message && <div className="confirm-message">{state.message}</div>}
      {state.reason && (
        <>
          {state.reasonOptions && (
            <div className="chip-row">
              {state.reasonOptions.map((r) => (
                <button type="button" key={r} className={`chip ${reason === r ? 'active' : ''}`} onClick={() => setReason(r)}>
                  {r}
                </button>
              ))}
            </div>
          )}
          <Field label={state.reasonLabel ?? (state.reason === 'required' ? 'Motivo (obrigatório)' : 'Motivo (opcional)')}>
            <textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} rows={3} />
          </Field>
        </>
      )}
    </Modal>
  )
}

// ---------- Form ----------
export function Button({
  variant = 'primary',
  size = 'md',
  loading,
  children,
  className = '',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'success'; size?: 'sm' | 'md' | 'lg'; loading?: boolean }) {
  return (
    <button type="button" className={`btn btn-${variant} btn-${size} ${className}`} disabled={loading || rest.disabled} {...rest}>
      {loading && <span className="spinner spinner-sm" aria-hidden />}
      {children}
    </button>
  )
}

export function Field({ label, hint, error, children, className = '' }: { label: ReactNode; hint?: ReactNode; error?: string | null; children: ReactNode; className?: string }) {
  return (
    <label className={`field ${error ? 'field-error' : ''} ${className}`}>
      <span className="field-label">{label}</span>
      {children}
      {error ? <span className="field-msg error">{error}</span> : hint ? <span className="field-msg">{hint}</span> : null}
    </label>
  )
}

export const Input = (props: InputHTMLAttributes<HTMLInputElement>) => <input className="input" {...props} />
export const Textarea = (props: TextareaHTMLAttributes<HTMLTextAreaElement>) => <textarea className="input" {...props} />
export const Select = (props: SelectHTMLAttributes<HTMLSelectElement>) => <select className="input" {...props} />

export function Toggle({ checked, onChange, label, description }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; description?: ReactNode }) {
  return (
    <label className="toggle">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="toggle-track" aria-hidden>
        <span className="toggle-thumb" />
      </span>
      <span className="toggle-text">
        <span>{label}</span>
        {description && <small>{description}</small>}
      </span>
    </label>
  )
}

export function Spinner({ label = 'Carregando…' }: { label?: string }) {
  return (
    <div className="loading-block" role="status">
      <span className="spinner" aria-hidden />
      <span>{label}</span>
    </div>
  )
}

export function Empty({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      {icon && <div className="empty-icon">{icon}</div>}
      <strong>{title}</strong>
      {children && <p>{children}</p>}
    </div>
  )
}

export function ErrorBlock({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  return (
    <div className="error-block" role="alert">
      <strong>Não foi possível carregar.</strong>
      <p>{errorMessage(error)}</p>
      {onRetry && (
        <Button variant="secondary" size="sm" onClick={onRetry}>
          Tentar novamente
        </Button>
      )}
    </div>
  )
}

// ---------- Hooks ----------
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const [state, setState] = useState<{ data: T | null; error: unknown; loading: boolean }>({ data: null, error: null, loading: true })
  const fnRef = useRef(fn)
  fnRef.current = fn
  const reload = useCallback(async (silent = false) => {
    if (!silent) setState((s) => ({ ...s, loading: true }))
    try {
      const data = await fnRef.current()
      setState({ data, error: null, loading: false })
      return data
    } catch (error) {
      setState((s) => ({ ...s, error, loading: false }))
      return null
    }
  }, [])
  useEffect(() => {
    void reload()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
  return { ...state, reload, setData: (data: T) => setState((s) => ({ ...s, data })) }
}
