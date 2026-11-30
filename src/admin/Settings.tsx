import { Check, ImagePlus, Pencil, Plus, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { PAYMENT_METHOD_LABEL, PAYMENT_METHODS, WEEKDAYS, type PaymentMethod } from '../../shared/domain'
import { Button, confirmDialog, ErrorBlock, Field, Input, Modal, Select, Spinner, Textarea, Toggle, toast, toastError, useAsync } from '../components/ui'
import { api } from '../lib/api'
import { centsToInput, date, money, parseMoney } from '../lib/format'
import { PageHeader, useMe } from './shared'

type SettingsData = {
  name: string
  tagline: string | null
  timezone: string
  phone: string | null
  whatsapp: string | null
  email: string | null
  address: string | null
  logoUrl: string | null
  heroImageUrl: string | null
  basePrepMinutes: number
  baseDeliveryMinutes: number
  extraMinutes: number
  minOrderCents: number
  capacityPerSlot: number
  slotMinutes: number
  deliveryEnabled: boolean
  pickupEnabled: boolean
  paymentMethods: PaymentMethod[]
  autoAccept: boolean
  kitchenCanAccept: boolean
  allowNegativeStock: boolean
  hideOutOfStock: boolean
  customerCancelMinutes: number
  cancellationPolicy: string | null
  privacyTextVersion: string
  hours: { weekday: number; opens: string; closes: string }[]
  exceptions: { id: number; date: string; closed: number; opens: string | null; closes: string | null; note: string | null }[]
}

const TABS = ['Loja', 'Horários', 'Áreas de entrega', 'Operação e pagamento'] as const

export function Settings() {
  const [tab, setTab] = useState<(typeof TABS)[number]>('Loja')
  const { data, error, reload } = useAsync(() => api<SettingsData>('/v1/admin/settings'))
  if (error) return <ErrorBlock error={error} onRetry={reload} />
  if (!data) return <Spinner />
  return (
    <div>
      <PageHeader title="Configurações" subtitle="Alterações são registradas na auditoria." />
      <div className="tabs" role="tablist">
        {TABS.map((t) => <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>{t}</button>)}
      </div>
      {tab === 'Loja' && <StoreTab data={data} onSaved={() => reload(true)} />}
      {tab === 'Horários' && <HoursTab data={data} onSaved={() => reload(true)} />}
      {tab === 'Áreas de entrega' && <ZonesTab />}
      {tab === 'Operação e pagamento' && <OperationTab data={data} onSaved={() => reload(true)} />}
    </div>
  )
}

async function patch(body: Record<string, unknown>, onSaved: () => void) {
  try {
    await api('/v1/admin/settings', { method: 'PATCH', body })
    toast('Configurações salvas.')
    onSaved()
  } catch (e) {
    toastError(e)
  }
}

function StoreTab({ data, onSaved }: { data: SettingsData; onSaved: () => void }) {
  const { reloadMe } = useMe()
  const [f, setF] = useState({ ...data, tagline: data.tagline ?? '', phone: data.phone ?? '', whatsapp: data.whatsapp ?? '', email: data.email ?? '', address: data.address ?? '' })
  return (
    <>
    <section className="card">
      <h3 className="card-title">Imagens da loja</h3>
      <p className="muted small">As imagens ficam guardadas no banco de dados do sistema. Trocar ou remover vale na hora para os clientes.</p>
      <div className="store-images">
        <StoreImageUpload kind="logo" label="Logo" hint="Quadrado, mín. 200×200 px · PNG, JPG ou WEBP · até 1 MB" url={data.logoUrl} onChanged={() => { onSaved(); reloadMe() }} />
        <StoreImageUpload kind="hero" label="Foto de capa" hint="Horizontal, ideal 1600×700 px · PNG, JPG ou WEBP · até 3 MB" url={data.heroImageUrl} onChanged={onSaved} />
      </div>
    </section>
    <section className="card">
      <div className="grid-2">
        <Field label="Nome da loja"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Fuso horário" hint="Usado em horários e relatórios."><Input value={f.timezone} onChange={(e) => setF({ ...f, timezone: e.target.value })} /></Field>
      </div>
      <Field label="Frase de apresentação"><Input value={f.tagline} onChange={(e) => setF({ ...f, tagline: e.target.value })} maxLength={160} /></Field>
      <Field label="Endereço (exibido para retirada)"><Input value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></Field>
      <div className="grid-3">
        <Field label="Telefone"><Input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
        <Field label="WhatsApp (com DDI, ex.: +5511…)"><Input value={f.whatsapp} onChange={(e) => setF({ ...f, whatsapp: e.target.value })} /></Field>
        <Field label="E-mail"><Input value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
      </div>
      <Button
        onClick={() =>
          patch({ name: f.name, timezone: f.timezone, tagline: f.tagline || null, address: f.address || null, phone: f.phone || null, whatsapp: f.whatsapp || null, email: f.email || null }, () => {
            onSaved()
            reloadMe()
          })
        }
      >
        Salvar dados da loja
      </Button>
    </section>
    </>
  )
}

const MAX_BYTES = { logo: 1024 * 1024, hero: 3 * 1024 * 1024 }

/** Envio de imagem com pré-visualização. A imagem é gravada no banco ao confirmar. */
function StoreImageUpload({ kind, label, hint, url, onChanged }: { kind: 'logo' | 'hero'; label: string; hint: string; url: string | null; onChanged: () => void }) {
  const [preview, setPreview] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  const pick = (file: File | undefined) => {
    if (!file) return
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) return toast('Use uma imagem PNG, JPG ou WEBP.', 'error')
    if (file.size > MAX_BYTES[kind]) return toast(`Imagem muito grande: o limite é ${MAX_BYTES[kind] / 1024 / 1024} MB.`, 'error')
    const reader = new FileReader()
    reader.onload = () => setPreview(String(reader.result))
    reader.onerror = () => toast('Não foi possível ler o arquivo.', 'error')
    reader.readAsDataURL(file)
  }

  const reset = () => {
    setPreview(null)
    if (inputRef.current) inputRef.current.value = ''
  }

  const upload = async () => {
    if (!preview) return
    setBusy(true)
    try {
      await api(`/v1/admin/settings/images/${kind}`, { body: { dataUrl: preview } })
      toast(`${label} atualizada.`)
      reset()
      onChanged()
    } catch (e) {
      toastError(e)
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    const ok = await confirmDialog({ title: `Remover ${label.toLowerCase()}?`, message: kind === 'logo' ? 'A loja volta a mostrar o símbolo padrão.' : 'A loja fica sem imagem de capa.', danger: true, confirmLabel: 'Remover' })
    if (ok === null) return
    setBusy(true)
    try {
      await api(`/v1/admin/settings/images/${kind}`, { method: 'DELETE' })
      toast(`${label} removida.`)
      onChanged()
    } catch (e) {
      toastError(e)
    } finally {
      setBusy(false)
    }
  }

  const shown = preview ?? url
  const external = !preview && url && !url.startsWith('/media/')
  return (
    <div className={`image-upload ${kind}`}>
      <span className="field-label">{label}</span>
      <div
        className={`image-drop ${preview ? 'pending' : ''}`}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault()
          pick(e.dataTransfer.files[0])
        }}
      >
        {shown ? <img src={shown} alt={`Pré-visualização: ${label}`} /> : <span className="muted small">Arraste uma imagem aqui</span>}
        {preview && <span className="image-badge">Pré-visualização — ainda não salva</span>}
      </div>
      <span className="field-msg">{hint}</span>
      {external && <span className="field-msg">Imagem atual vem de um link externo. Envie um arquivo para guardá-la no banco.</span>}
      <div className="row">
        <input ref={inputRef} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => pick(e.target.files?.[0])} />
        {preview ? (
          <>
            <Button size="sm" loading={busy} onClick={upload}><Check size={14} /> Salvar imagem</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={reset}>Cancelar</Button>
          </>
        ) : (
          <>
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => inputRef.current?.click()}><ImagePlus size={14} /> {url ? 'Trocar imagem' : 'Enviar imagem'}</Button>
            {url && <Button size="sm" variant="ghost" className="danger-text" loading={busy} onClick={remove}><Trash2 size={14} /> Remover</Button>}
          </>
        )}
      </div>
    </div>
  )
}

function HoursTab({ data, onSaved }: { data: SettingsData; onSaved: () => void }) {
  const [hours, setHours] = useState(data.hours.map((h) => ({ weekday: h.weekday, opens: h.opens, closes: h.closes })))
  const [ex, setEx] = useState({ date: '', closed: true, opens: '', closes: '', note: '' })
  useEffect(() => setHours(data.hours.map((h) => ({ weekday: h.weekday, opens: h.opens, closes: h.closes }))), [data.hours])
  const save = async () => {
    try {
      await api('/v1/admin/settings/hours', { method: 'PUT', body: { hours } })
      toast('Horários salvos.')
      onSaved()
    } catch (e) {
      toastError(e)
    }
  }
  const addException = async () => {
    try {
      await api('/v1/admin/settings/exceptions', { body: { date: ex.date, closed: ex.closed, opens: ex.closed ? null : ex.opens, closes: ex.closed ? null : ex.closes, note: ex.note || null } })
      setEx({ date: '', closed: true, opens: '', closes: '', note: '' })
      onSaved()
    } catch (e) {
      toastError(e)
    }
  }
  return (
    <div className="two-col even">
      <section className="card">
        <h3 className="card-title">Horário semanal</h3>
        <p className="muted small">Janelas que passam da meia-noite são aceitas (ex.: 18:00 → 00:30).</p>
        {WEEKDAYS.map((d, wd) => (
          <div key={d} className="hours-row">
            <strong>{d}</strong>
            <div className="grow">
              {hours.map((h, i) => (h.weekday === wd ? (
                <div key={i} className="hours-window">
                  <Input type="time" value={h.opens} onChange={(e) => setHours(hours.map((x, j) => (j === i ? { ...x, opens: e.target.value } : x)))} aria-label={`${d} abre`} />
                  <span>às</span>
                  <Input type="time" value={h.closes} onChange={(e) => setHours(hours.map((x, j) => (j === i ? { ...x, closes: e.target.value } : x)))} aria-label={`${d} fecha`} />
                  <button className="icon-btn" onClick={() => setHours(hours.filter((_, j) => j !== i))} aria-label="Remover janela"><Trash2 size={14} /></button>
                </div>
              ) : null))}
              {!hours.some((h) => h.weekday === wd) && <span className="muted small">Fechado</span>}
            </div>
            <button className="link-btn small" onClick={() => setHours([...hours, { weekday: wd, opens: '18:00', closes: '23:00' }])}>+ janela</button>
          </div>
        ))}
        <Button onClick={save}>Salvar horários</Button>
      </section>
      <section className="card">
        <h3 className="card-title">Feriados e exceções</h3>
        <div className="grid-2">
          <Field label="Data"><Input type="date" value={ex.date} onChange={(e) => setEx({ ...ex, date: e.target.value })} /></Field>
          <Field label="Tipo">
            <Select value={ex.closed ? 'closed' : 'special'} onChange={(e) => setEx({ ...ex, closed: e.target.value === 'closed' })}>
              <option value="closed">Fechado o dia todo</option>
              <option value="special">Horário especial</option>
            </Select>
          </Field>
        </div>
        {!ex.closed && (
          <div className="grid-2">
            <Field label="Abre"><Input type="time" value={ex.opens} onChange={(e) => setEx({ ...ex, opens: e.target.value })} /></Field>
            <Field label="Fecha"><Input type="time" value={ex.closes} onChange={(e) => setEx({ ...ex, closes: e.target.value })} /></Field>
          </div>
        )}
        <Field label="Observação"><Input value={ex.note} onChange={(e) => setEx({ ...ex, note: e.target.value })} placeholder="Ex.: Natal" /></Field>
        <Button variant="secondary" disabled={!ex.date} onClick={addException}><Plus size={15} /> Adicionar exceção</Button>
        <ul className="simple-list mt">
          {data.exceptions.map((x) => (
            <li key={x.id}>
              <strong>{date(`${x.date}T12:00:00`)}</strong> — {x.closed ? 'Fechado' : `${x.opens}–${x.closes}`} {x.note && <span className="muted">({x.note})</span>}
              <button className="icon-btn" aria-label="Remover" onClick={async () => { await api(`/v1/admin/settings/exceptions/${x.id}`, { method: 'DELETE' }).catch(toastError); onSaved() }}><Trash2 size={14} /></button>
            </li>
          ))}
          {!data.exceptions.length && <li className="muted">Nenhuma exceção cadastrada.</li>}
        </ul>
      </section>
    </div>
  )
}

type Zone = { id: number; name: string; kind: 'DISTRICT' | 'ZIP_RANGE'; districts: string[]; zipStart: string | null; zipEnd: string | null; feeCents: number; freeAboveCents: number | null; minOrderCents: number; extraMinutes: number; active: boolean; position: number }

function ZonesTab() {
  const { data, error, reload } = useAsync(() => api<Zone[]>('/v1/admin/zones'))
  const [editing, setEditing] = useState<Zone | 'new' | null>(null)
  if (error) return <ErrorBlock error={error} onRetry={reload} />
  if (!data) return <Spinner />
  return (
    <section className="card">
      <div className="card-head">
        <div>
          <h3 className="card-title">Áreas de entrega</h3>
          <p className="muted small">O endereço é comparado na ordem abaixo: primeiro por bairro, depois por faixa de CEP. Fora de todas as áreas, o checkout é bloqueado com explicação.</p>
        </div>
        <Button onClick={() => setEditing('new')}><Plus size={15} /> Nova área</Button>
      </div>
      <table className="table">
        <thead><tr><th>Área</th><th>Regra</th><th className="num">Taxa</th><th className="num">Mínimo</th><th className="num">+ tempo</th><th></th></tr></thead>
        <tbody>
          {data.map((z) => (
            <tr key={z.id} className={z.active ? '' : 'muted'}>
              <td><strong>{z.name}</strong> {!z.active && <small className="badge">Inativa</small>}</td>
              <td className="small">{z.kind === 'DISTRICT' ? z.districts.join(', ') : `CEP ${z.zipStart} a ${z.zipEnd}`}</td>
              <td className="num">{money(z.feeCents)}{z.freeAboveCents ? <small className="muted"><br />grátis acima de {money(z.freeAboveCents)}</small> : null}</td>
              <td className="num">{money(z.minOrderCents)}</td>
              <td className="num">{z.extraMinutes} min</td>
              <td className="row-actions">
                <Button size="sm" variant="secondary" onClick={() => setEditing(z)}><Pencil size={14} /></Button>
                <Button size="sm" variant="ghost" onClick={async () => { await api(`/v1/admin/zones/${z.id}`, { method: 'DELETE' }).catch(toastError); void reload(true) }}><Trash2 size={14} /></Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {editing && <ZoneForm zone={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => reload(true)} />}
    </section>
  )
}

function ZoneForm({ zone, onClose, onSaved }: { zone: Zone | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({
    name: zone?.name ?? '',
    kind: zone?.kind ?? 'DISTRICT',
    districts: (zone?.districts ?? []).join(', '),
    zipStart: zone?.zipStart ?? '',
    zipEnd: zone?.zipEnd ?? '',
    fee: centsToInput(zone?.feeCents ?? 0),
    freeAbove: centsToInput(zone?.freeAboveCents),
    minOrder: centsToInput(zone?.minOrderCents ?? 0),
    extraMinutes: zone?.extraMinutes ?? 0,
    active: zone?.active ?? true,
    position: zone?.position ?? 0,
  })
  const save = async () => {
    try {
      const body = {
        name: f.name,
        kind: f.kind,
        districts: f.districts.split(',').map((d) => d.trim()).filter(Boolean),
        zipStart: f.zipStart || null,
        zipEnd: f.zipEnd || null,
        feeCents: parseMoney(f.fee || '0'),
        freeAboveCents: f.freeAbove ? parseMoney(f.freeAbove) : null,
        minOrderCents: parseMoney(f.minOrder || '0'),
        extraMinutes: Number(f.extraMinutes) || 0,
        active: f.active,
        position: Number(f.position) || 0,
      }
      if (zone) await api(`/v1/admin/zones/${zone.id}`, { method: 'PUT', body })
      else await api('/v1/admin/zones', { body })
      toast('Área salva.')
      onSaved()
      onClose()
    } catch (e) {
      toastError(e)
    }
  }
  return (
    <Modal title={zone ? `Editar ${zone.name}` : 'Nova área de entrega'} onClose={onClose} footer={<Button onClick={save} disabled={!f.name}>Salvar</Button>}>
      <div className="grid-2">
        <Field label="Nome"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Regra">
          <Select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as Zone['kind'] })}>
            <option value="DISTRICT">Lista de bairros</option>
            <option value="ZIP_RANGE">Faixa de CEP</option>
          </Select>
        </Field>
      </div>
      {f.kind === 'DISTRICT' ? (
        <Field label="Bairros (separados por vírgula)" hint="A comparação ignora acentos e maiúsculas."><Textarea rows={3} value={f.districts} onChange={(e) => setF({ ...f, districts: e.target.value })} /></Field>
      ) : (
        <div className="grid-2">
          <Field label="CEP inicial"><Input value={f.zipStart} onChange={(e) => setF({ ...f, zipStart: e.target.value })} placeholder="01300-000" /></Field>
          <Field label="CEP final"><Input value={f.zipEnd} onChange={(e) => setF({ ...f, zipEnd: e.target.value })} placeholder="01399-999" /></Field>
        </div>
      )}
      <div className="grid-3">
        <Field label="Taxa (R$)"><Input value={f.fee} onChange={(e) => setF({ ...f, fee: e.target.value })} inputMode="decimal" /></Field>
        <Field label="Grátis acima de (R$)"><Input value={f.freeAbove} onChange={(e) => setF({ ...f, freeAbove: e.target.value })} inputMode="decimal" /></Field>
        <Field label="Pedido mínimo (R$)"><Input value={f.minOrder} onChange={(e) => setF({ ...f, minOrder: e.target.value })} inputMode="decimal" /></Field>
      </div>
      <div className="grid-2">
        <Field label="Tempo extra (min)"><Input type="number" min={0} value={f.extraMinutes} onChange={(e) => setF({ ...f, extraMinutes: Number(e.target.value) })} /></Field>
        <Field label="Ordem de verificação"><Input type="number" min={0} value={f.position} onChange={(e) => setF({ ...f, position: Number(e.target.value) })} /></Field>
      </div>
      <Toggle checked={f.active} onChange={(v) => setF({ ...f, active: v })} label="Ativa" />
    </Modal>
  )
}

function OperationTab({ data, onSaved }: { data: SettingsData; onSaved: () => void }) {
  const [f, setF] = useState({ ...data, minOrder: centsToInput(data.minOrderCents), cancellationPolicy: data.cancellationPolicy ?? '' })
  const set = (p: Partial<typeof f>) => setF((c) => ({ ...c, ...p }))
  const save = () =>
    patch(
      {
        basePrepMinutes: Number(f.basePrepMinutes),
        baseDeliveryMinutes: Number(f.baseDeliveryMinutes),
        minOrderCents: parseMoney(f.minOrder || '0'),
        capacityPerSlot: Number(f.capacityPerSlot),
        slotMinutes: Number(f.slotMinutes),
        deliveryEnabled: f.deliveryEnabled,
        pickupEnabled: f.pickupEnabled,
        paymentMethods: f.paymentMethods,
        autoAccept: f.autoAccept,
        kitchenCanAccept: f.kitchenCanAccept,
        allowNegativeStock: f.allowNegativeStock,
        hideOutOfStock: f.hideOutOfStock,
        customerCancelMinutes: Number(f.customerCancelMinutes),
        cancellationPolicy: f.cancellationPolicy || null,
        privacyTextVersion: f.privacyTextVersion,
      },
      onSaved,
    )
  return (
    <div className="two-col even">
      <section className="card">
        <h3 className="card-title">Tempo e capacidade</h3>
        <div className="grid-2">
          <Field label="Tempo base de preparo (min)"><Input type="number" min={1} value={f.basePrepMinutes} onChange={(e) => set({ basePrepMinutes: Number(e.target.value) })} /></Field>
          <Field label="Tempo base de entrega (min)"><Input type="number" min={0} value={f.baseDeliveryMinutes} onChange={(e) => set({ baseDeliveryMinutes: Number(e.target.value) })} /></Field>
        </div>
        <div className="grid-2">
          <Field label="Máx. de pedidos por janela" hint="0 = sem limite"><Input type="number" min={0} value={f.capacityPerSlot} onChange={(e) => set({ capacityPerSlot: Number(e.target.value) })} /></Field>
          <Field label="Duração da janela (min)"><Input type="number" min={5} value={f.slotMinutes} onChange={(e) => set({ slotMinutes: Number(e.target.value) })} /></Field>
        </div>
        <Field label="Pedido mínimo da loja (R$)"><Input value={f.minOrder} onChange={(e) => set({ minOrder: e.target.value })} inputMode="decimal" /></Field>
        <Toggle checked={f.deliveryEnabled} onChange={(v) => set({ deliveryEnabled: v })} label="Entrega ativa" />
        <Toggle checked={f.pickupEnabled} onChange={(v) => set({ pickupEnabled: v })} label="Retirada ativa" />
        <h3 className="card-title mt">Políticas</h3>
        <Toggle checked={f.autoAccept} onChange={(v) => set({ autoAccept: v })} label="Aceite automático" description="Pedidos válidos vão direto para Confirmado." />
        <Toggle checked={f.kitchenCanAccept} onChange={(v) => set({ kitchenCanAccept: v })} label="Cozinha pode aceitar pedidos" />
        <Toggle checked={f.allowNegativeStock} onChange={(v) => set({ allowNegativeStock: v })} label="Permitir estoque negativo" description="Desativado: produtos sem insumo suficiente ficam esgotados." />
        <Toggle checked={f.hideOutOfStock} onChange={(v) => set({ hideOutOfStock: v })} label="Ocultar itens esgotados" description="Desativado: aparecem como indisponíveis." />
      </section>
      <section className="card">
        <h3 className="card-title">Pagamento</h3>
        {PAYMENT_METHODS.map((m) => (
          <Toggle key={m} checked={f.paymentMethods.includes(m)} onChange={(v) => set({ paymentMethods: v ? [...f.paymentMethods, m] : f.paymentMethods.filter((x) => x !== m) })} label={PAYMENT_METHOD_LABEL[m]} />
        ))}
        <p className="muted small">Pix e cartão online usam o gateway configurado no servidor (atualmente: simulado para homologação).</p>
        <h3 className="card-title mt">Cancelamento e privacidade</h3>
        <Field label="Cliente pode cancelar até X min após a confirmação"><Input type="number" min={0} value={f.customerCancelMinutes} onChange={(e) => set({ customerCancelMinutes: Number(e.target.value) })} /></Field>
        <Field label="Texto da política de cancelamento"><Textarea rows={4} value={f.cancellationPolicy} onChange={(e) => set({ cancellationPolicy: e.target.value })} /></Field>
        <Field label="Versão do texto de privacidade" hint="Registrada junto a cada consentimento."><Input value={f.privacyTextVersion} onChange={(e) => set({ privacyTextVersion: e.target.value })} /></Field>
      </section>
      <div><Button onClick={save}>Salvar operação e pagamento</Button></div>
    </div>
  )
}
