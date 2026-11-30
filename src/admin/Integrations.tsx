import { RefreshCw, RotateCcw } from 'lucide-react'
import { Button, ErrorBlock, Spinner, toast, toastError, useAsync } from '../components/ui'
import { api } from '../lib/api'
import { dateTime } from '../lib/format'
import { PageHeader } from './shared'

type Data = {
  n8nConfigured: boolean
  whatsappConfigured: boolean
  paymentProvider: string
  stats: Record<string, number>
  events: { id: number; eventId: string; type: string; aggregateId: string; status: string; attempts: number; lastError: string | null; createdAt: string; sentAt: string | null }[]
  webhooks: { provider: string; eventId: string; type: string | null; result: string | null; receivedAt: string }[]
}

const STATUS_TONE: Record<string, string> = { SENT: 'ok', PENDING: '', FAILED: 'warn', DEAD: 'danger', SKIPPED: '' }

export function Integrations() {
  const { data, error, reload } = useAsync(() => api<Data>('/v1/admin/integrations'))
  if (error) return <ErrorBlock error={error} onRetry={reload} />
  if (!data) return <Spinner />
  const retry = async (id: number) => {
    try {
      await api(`/v1/admin/integrations/outbox/${id}/retry`, { body: {} })
      toast('Evento reenfileirado.')
      setTimeout(() => reload(true), 1500)
    } catch (e) {
      toastError(e)
    }
  }
  return (
    <div>
      <PageHeader title="Integrações" subtitle="Eventos de pedido são gravados na outbox e enviados ao n8n com retry. Se o n8n ou o WhatsApp caírem, a operação continua." actions={<Button variant="ghost" onClick={() => reload()}><RefreshCw size={15} /> Atualizar</Button>} />
      <div className="kpi-row">
        <div className={`kpi ${data.n8nConfigured ? '' : 'warn'}`}><span>n8n (webhook)</span><strong>{data.n8nConfigured ? 'Configurado' : 'Não configurado'}</strong><small>{data.n8nConfigured ? '' : 'Defina N8N_WEBHOOK_URL no .env'}</small></div>
        <div className={`kpi ${data.whatsappConfigured ? '' : 'warn'}`}><span>WhatsApp Cloud API</span><strong>{data.whatsappConfigured ? 'Configurado' : 'Não configurado'}</strong><small>{data.whatsappConfigured ? '' : 'WHATSAPP_APP_SECRET / VERIFY_TOKEN'}</small></div>
        <div className="kpi"><span>Gateway de pagamento</span><strong>{data.paymentProvider === 'mock' ? 'Simulado' : data.paymentProvider}</strong></div>
        <div className="kpi"><span>Outbox</span><strong>{data.stats.SENT ?? 0} enviados</strong><small>{data.stats.PENDING ?? 0} pendentes · {data.stats.FAILED ?? 0} com retry · {data.stats.DEAD ?? 0} falhos · {data.stats.SKIPPED ?? 0} ignorados</small></div>
      </div>
      <h2 className="section-title">Eventos recentes</h2>
      <div className="table-wrap">
        <table className="table compact">
          <thead><tr><th>Criado</th><th>Evento</th><th>Status</th><th className="num">Tentativas</th><th>Erro</th><th></th></tr></thead>
          <tbody>
            {data.events.map((e) => (
              <tr key={e.id}>
                <td>{dateTime(e.createdAt)}</td>
                <td><span className="mono">{e.type}</span><br /><small className="muted mono">{e.eventId}</small></td>
                <td><span className={`badge ${STATUS_TONE[e.status] ?? ''}`}>{e.status}</span></td>
                <td className="num">{e.attempts}</td>
                <td className="small">{e.lastError}</td>
                <td>{['FAILED', 'DEAD', 'SKIPPED'].includes(e.status) && <Button size="sm" variant="ghost" onClick={() => retry(e.id)}><RotateCcw size={13} /> Reenviar</Button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h2 className="section-title mt-lg">Webhooks recebidos</h2>
      <div className="table-wrap">
        <table className="table compact">
          <thead><tr><th>Recebido</th><th>Provedor</th><th>Tipo</th><th>Resultado</th></tr></thead>
          <tbody>
            {data.webhooks.map((w) => <tr key={`${w.provider}-${w.eventId}`}><td>{dateTime(w.receivedAt)}</td><td>{w.provider}</td><td>{w.type}</td><td>{w.result}</td></tr>)}
            {!data.webhooks.length && <tr><td colSpan={4} className="muted">Nenhum webhook recebido.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  )
}
