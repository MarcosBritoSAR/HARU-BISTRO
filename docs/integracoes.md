# Integrações: n8n, WhatsApp e gateway de pagamento

O backend é a fonte da verdade (DOCUMENT.md §7.1). n8n e WhatsApp apenas recebem eventos e enviam mensagens.
Se ficarem fora do ar, pedidos e painel continuam funcionando; os eventos aguardam na outbox.

## 1. Eventos enviados ao n8n (outbox)

Configure `N8N_WEBHOOK_URL` com a URL de um nó **Webhook (POST)** do n8n. O worker envia a cada 5 s:

```
POST {N8N_WEBHOOK_URL}
content-type: application/json
x-event-id: evt_...
x-signature: <HMAC-SHA256 hex do corpo bruto com N8N_SECRET>
```

```json
{
  "event_id": "evt_mx2n...",
  "type": "order.status_changed",
  "occurred_at": "2026-11-30T00:00:00.000Z",
  "aggregate": { "type": "order", "id": "<uuid>", "version": 7 },
  "data": {
    "public_number": "H-1042",
    "status": "READY",
    "status_label": "Pronto",
    "payment_status": "PAID",
    "fulfillment": "DELIVERY",
    "customer_name": "Ana Souza",
    "customer_phone": "+5511999999999",
    "total_cents": 12490,
    "estimated_minutes": 55,
    "tracking_url_path": "/pedido/<token>"
  }
}
```

Responda `2xx` para confirmar. Erros `5xx`, `408`, `429` ou timeout (8 s) geram retry com backoff
(30 s, 1 min, 2 min… até 1 h, máx. 8 tentativas → `DEAD`). Outros `4xx` são permanentes. Reenvio manual em
**Painel › Integrações**.

### Tipos de evento

| Tipo | Quando | Mensagem sugerida (WF do §7.2) |
|---|---|---|
| `order.created` | Pedido criado | — (aviso interno) |
| `payment.pix_created` | Cobrança Pix gerada | WF-03: link para pagar |
| `payment.approved` / `payment.failed` / `payment.refunded` | Gateway respondeu | WF-03 |
| `order.confirmed` | Loja aceitou | WF-01: "Pedido confirmado" |
| `order.status_changed` | Toda mudança de status (`data.previous_status`, `data.reason`) | WF-02 |
| `order.updated` | Pedido editado pela equipe | aviso de novo total |
| `auth.otp_requested` | Cliente pediu código (`data.code`) | template de autenticação |
| `inventory.low_stock` / `inventory.out_of_stock` | Insumo cruzou o mínimo | alerta à gerência |
| `whatsapp.message_received` | Mensagem recebida no WhatsApp | WF-05: atendimento humano |
| `support.handoff_requested` | n8n pediu atendimento humano | alerta à equipe |

**Idempotência no n8n:** deduplique por `event_id` (ou `aggregate.id + aggregate.version` para status).
Nunca envie mensagem de marketing sem verificar `marketing_consent` (abaixo).

## 2. API para o n8n

Autenticação: header `x-n8n-secret: {N8N_SECRET}`.

- `GET /v1/integrations/n8n/orders/{order_id}` — contexto mínimo: número, status, primeiro nome, telefone,
  `marketing_consent`, total, previsão e `tracking_url` completa.
- `POST /v1/integrations/n8n/events` — reportar resultado (aparece na linha do tempo do pedido):

```json
{ "type": "notification.sent", "event_id": "evt_...", "order_id": "<uuid>", "provider_message_id": "wamid..." }
```

Tipos: `notification.sent`, `notification.failed`, `handoff.requested`.

## 3. WhatsApp Cloud API (entrada)

- Webhook: `GET/POST {PUBLIC_URL}/v1/webhooks/whatsapp`
- `WHATSAPP_VERIFY_TOKEN`: token de verificação configurado no app da Meta.
- `WHATSAPP_APP_SECRET`: valida `X-Hub-Signature-256`.
- Mensagens são deduplicadas por `id` e repassadas ao n8n como `whatsapp.message_received`.
- Palavras **SAIR / PARAR / STOP** retiram o consentimento de marketing automaticamente (registrado no histórico).
- O envio de mensagens (templates aprovados) é feito pelo n8n com as credenciais da Meta — nunca pelo código.

## 4. Gateway de pagamento

`PAYMENT_PROVIDER=mock` simula Pix (com QR Code e copia-e-cola) e cartão, incluindo o **webhook assinado**
(`POST /v1/webhooks/payments/mock`, header `x-signature` = HMAC-SHA256 com `PAYMENT_WEBHOOK_SECRET`). Na página
do pedido aparecem botões "Aprovar/Recusar" apenas fora de produção.

Para um provedor real (Mercado Pago, Pagar.me, Asaas…): implemente a interface `PaymentGateway` em
`server/services/payments.ts` (`createCharge`, `refund`), registre-a em `gateways` e adicione a verificação de
assinatura do provedor em `server/routes/webhooks.ts`. O restante do fluxo (idempotência, eventos fora de ordem,
aprovação tardia → estorno automático, expiração de Pix) já está pronto.
