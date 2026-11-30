# Haru Bistrô — Sistema de delivery de sushi

Sistema web completo (loja do cliente + painel administrativo/operacional), implementado a partir de
[DOCUMENT.md](DOCUMENT.md). Funciona no navegador em celular, tablet e computador, sem app nativo.

## Como rodar

Requisito: **Node.js 24 ou superior** (usa o SQLite e a execução de TypeScript nativos do Node).

```bash
npm install
npm run build      # verifica tipos e compila o frontend
npm start          # http://localhost:3333  (loja + painel + API)
```

Desenvolvimento com recarga automática (API na 3333 + Vite na 5173):

```bash
npm run dev        # abra http://localhost:5173
npm test           # testes de integração da API
```

Na primeira execução o banco `data/sushi.db` é criado com cardápio, fichas técnicas, áreas de entrega,
cupons, usuários e 14 dias de pedidos de demonstração. Para recomeçar do zero, apague a pasta `data/`.
Configurações opcionais: copie `.env.example` para `.env`.

### Acessos de demonstração (troque as senhas antes de usar de verdade)

| Perfil | E-mail | Senha |
|---|---|---|
| Administrador | admin@haru.local | admin123 |
| Gerente | gerente@haru.local | haru1234 |
| Atendente | atendente@haru.local | haru1234 |
| Cozinha | cozinha@haru.local | haru1234 |
| Expedição | expedicao@haru.local | haru1234 |
| Entregador | entregador@haru.local | haru1234 |

Painel: `/admin`. Cupons de exemplo: `BEMVINDO10`, `FRETEGRATIS`, `HARU15`.
Bairros atendidos no exemplo: Bela Vista, Consolação, Liberdade, República, Sé, Jardins, Paraíso,
Vila Mariana, Pinheiros e outros (veja **Configurações › Áreas de entrega**).

> O horário de exemplo é 11:00–15:00 e 17:30–00:00 todos os dias. Fora dele, o checkout fica bloqueado
> (como exige o RF-075). Ajuste em **Configurações › Horários**.

## O que está pronto

**Cliente** — cardápio com busca e categorias; produto com adicionais (mín./máx., obrigatórios), observação
e alergênicos; carrinho revalidado no servidor; checkout com entrega/retirada, CEP com preenchimento
automático, área e taxa por bairro/faixa de CEP, cupom, previsão, consentimentos separados (termos ×
marketing); Pix com QR Code e expiração, cartão online, dinheiro com troco e cartão na entrega; página de
acompanhamento em tempo real com linha do tempo e cancelamento conforme política; conta por código OTP
(sem senha), endereços salvos, histórico, exportação e exclusão de dados (LGPD).

**Operação** — quadro Kanban em tempo real (SSE) com alerta sonoro, prazo prometido e atraso destacado
por cor e texto; aceitar/recusar com motivo; produção com itens marcáveis; despacho com entregador;
problemas e reabertura com motivo; impressão/reimpressão de comanda; pedido manual (telefone/WhatsApp/balcão);
edição de pedido com recálculo de total e estoque; pausa de novos pedidos e tempo adicional em picos.

**Gestão** — cardápio (categorias, produtos, adicionais, combos, promoção com vigência, disponibilidade por
dia/horário, fotos, ficha técnica com custo); estoque com baixa automática por ficha técnica, estorno no
cancelamento, entradas com custo médio, perdas, inventário e alertas de mínimo; cupons com regras e
simulação; clientes com consentimentos e anonimização; caixa (abertura, suprimento, sangria, fechamento
com diferença justificada); relatórios (faturamento, descontos, taxas, recebido, ticket, CMV teórico,
margem, ciclo, atrasos, rankings, gráficos) e exportação CSV; usuários e perfis (RBAC); auditoria imutável;
monitor de integrações com reenvio.

**Confiabilidade e segurança** — idempotência no checkout (duplo clique não duplica pedido nem cobrança);
webhooks assinados, deduplicados e tolerantes a ordem; outbox transacional com retry/backoff para n8n;
máquina de estados validada no backend; status de pagamento separado do status do pedido; sessões
server-side em cookie httpOnly; senhas com scrypt; rate limit; proteção CSRF por origem; headers de
segurança; token de acompanhamento não enumerável; telefone mascarado para atendente e no CSV.

## Estrutura

```
server/            API (Fastify + TypeScript executado nativamente pelo Node)
  routes/          HTTP: público/cliente, webhooks, admin
  services/        Regras de negócio: pedidos, cotação, estoque, pagamentos, outbox, relatórios…
  db.ts            Acesso ao banco e transações (único ponto a trocar para PostgreSQL)
  migrations.ts    Schema versionado
  seed.ts          Dados iniciais
shared/domain.ts   Estados, transições, permissões e rótulos (usado por API e frontend)
src/shop/          Loja do cliente
src/admin/         Painel administrativo e operacional
tests/             Testes de integração (casos do §13.2)
docs/              ADRs e guia de integrações
```

## Decisões e pendências

- **Banco:** SQLite embutido no MVP, com caminho documentado para PostgreSQL — [docs/adr/0001](docs/adr/0001-banco-de-dados.md).
- **Pagamento:** gateway **simulado** para homologação. Escolher o provedor (§17 item 3) e implementar a
  interface descrita em [docs/integracoes.md](docs/integracoes.md).
- **WhatsApp/n8n:** contrato de eventos e endpoints prontos; falta criar os workflows e templates na conta
  Meta (§17 item 12) — ver [docs/integracoes.md](docs/integracoes.md).
- **OTP:** sem provedor de SMS/WhatsApp, o código aparece na tela fora de produção. Em produção ele é
  entregue via evento `auth.otp_requested` para o n8n.
- Ainda dependem da operação (§17): CNPJ/fiscal, política final de cancelamento, capacidade real, fichas
  técnicas e custos reais, controle sanitário de lotes/validade.

## Produção (checklist mínimo)

1. `NODE_ENV=production`, `PUBLIC_URL` com HTTPS (atrás de proxy com TLS), segredos fortes no `.env`.
2. Trocar todas as senhas de demonstração (ou iniciar com `SEED_DEMO_ORDERS=false` e banco vazio).
3. Backup diário de `data/` (banco e uploads) e teste de restauração.
4. Configurar `N8N_WEBHOOK_URL` e o gateway real antes de abrir o canal ao público.
