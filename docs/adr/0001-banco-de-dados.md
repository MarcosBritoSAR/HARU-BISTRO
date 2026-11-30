# ADR 0001 — Banco de dados no MVP: SQLite embutido, com caminho para PostgreSQL

- **Status:** aceito
- **Data:** 2026-11-29
- **Afeta:** DOCUMENT.md §8.1 (Banco/ORM), §8.2 (Redis/fila), RNF-003, RNF-007

## Contexto

O documento recomenda PostgreSQL gerenciado + Prisma + Redis/BullMQ. O objetivo desta entrega é um sistema
**utilizável imediatamente** numa máquina sem PostgreSQL, Redis ou Docker configurados, para homologação
com a operação.

## Decisão

1. Usar o **SQLite nativo do Node.js** (`node:sqlite`, Node ≥ 24) com WAL e chaves estrangeiras.
2. Isolar todo acesso ao banco em `server/db.ts` (`db.all/get/run/insert/update` e `tx()`), com SQL explícito
   e portável. Nenhuma regra de negócio depende de recurso específico do SQLite, exceto os gatilhos de
   imutabilidade da auditoria (equivalentes existem em PostgreSQL).
3. Migrations versionadas em `server/migrations.ts`, aplicadas na inicialização.
4. Sem Redis no MVP: a **outbox fica no próprio banco** (tabela `outbox_events`) e um worker em processo a
   publica com retry e backoff. Rate limit em memória.

## Consequências

- (+) Zero infraestrutura: `npm install && npm run build && npm start`.
- (+) Transações sincronizadas: `BEGIN IMMEDIATE` serializa escritas; confirmação, baixa de estoque, cupom e
  pagamento são atômicos e não têm condição de corrida (teste "último item" em `tests/api.test.ts`).
- (−) Uma única instância da API escreve no banco. Atende a meta inicial (100 pedidos/dia, pico de 20/min),
  mas **não** escala horizontalmente.
- (−) Backup = cópia do arquivo `data/sushi.db` (use `sqlite3 .backup` ou pare a API). Sem PITR.

## Quando migrar para PostgreSQL

Migrar antes de: mais de uma instância da API, multiunidade, ou necessidade de PITR. Passos:

1. Implementar `db.ts` sobre `pg` (os métodos já são a única interface usada pelo restante do código;
   trocar `?` por `$n` e `INTEGER PRIMARY KEY AUTOINCREMENT` por `GENERATED ALWAYS AS IDENTITY`).
2. Tornar `db.*`/`tx()` assíncronos e propagar `await` nos serviços (mudança mecânica).
3. Mover outbox e jobs para BullMQ/Redis ou manter a outbox no PostgreSQL com `FOR UPDATE SKIP LOCKED`.
4. Mover rate limit para Redis.
