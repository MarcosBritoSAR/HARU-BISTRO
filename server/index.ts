import { existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import cookie from '@fastify/cookie'
import fastifyStatic from '@fastify/static'
import Fastify from 'fastify'
import { config } from './config.ts'
import { db, openDatabase } from './db.ts'
import { prefixedId } from './lib/crypto.ts'
import { errorHandler } from './http.ts'
import { adminManageRoutes } from './routes/admin-manage.ts'
import { adminOrderRoutes } from './routes/admin-orders.ts'
import { publicRoutes } from './routes/public.ts'
import { webhookRoutes } from './routes/webhooks.ts'
import { expirePendingPayments } from './services/orders.ts'
import { processOutbox } from './services/outbox.ts'
import { seedIfEmpty } from './seed.ts'

export async function buildApp(opts: { logger?: boolean } = {}) {
  const app = Fastify({
    logger: opts.logger === false ? false : { level: config.isProd ? 'info' : 'warn', redact: ['req.headers.cookie', 'req.headers.authorization'] },
    genReqId: () => prefixedId('req'),
    bodyLimit: 1024 * 1024,
    trustProxy: true,
  })

  // Mantém o corpo bruto para verificação de assinatura de webhooks.
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    req.rawBody = body as string
    if (!body) return done(null, {})
    try {
      done(null, JSON.parse(body as string))
    } catch {
      const err = new Error('JSON inválido') as Error & { statusCode: number }
      err.statusCode = 400
      done(err, undefined)
    }
  })

  await app.register(cookie)
  app.setErrorHandler(errorHandler)

  // Headers de segurança (RNF-004) e request_id em todas as respostas.
  app.addHook('onSend', async (req, reply) => {
    reply.header('x-request-id', req.id)
    reply.header('x-content-type-options', 'nosniff')
    reply.header('referrer-policy', 'strict-origin-when-cross-origin')
    reply.header('x-frame-options', 'DENY')
    reply.header('permissions-policy', 'camera=(), microphone=(), geolocation=(self)')
    if (config.isProd) reply.header('strict-transport-security', 'max-age=31536000; includeSubDomains')
    if (req.url.startsWith('/v1/')) reply.header('cache-control', 'no-store')
  })

  // Proteção CSRF: requisições que alteram estado com cookie de sessão precisam vir da mesma origem.
  app.addHook('onRequest', async (req, reply) => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return
    if (req.url.startsWith('/v1/webhooks/') || req.url.startsWith('/v1/integrations/')) return
    const origin = req.headers.origin
    if (!origin) return
    const host = req.headers['x-forwarded-host'] ?? req.headers.host
    const allowed = [config.publicUrl, `http://${host}`, `https://${host}`]
    if (!allowed.some((a) => a && origin === a.replace(/\/$/, ''))) {
      return reply.status(403).send({ error: { code: 'FORBIDDEN_ORIGIN', message: 'Origem não permitida.', request_id: req.id } })
    }
  })

  app.get('/v1/health', async () => {
    db.get('SELECT 1')
    return { status: 'ok', time: new Date().toISOString() }
  })

  await app.register(publicRoutes)
  await app.register(webhookRoutes)
  await app.register(adminOrderRoutes)
  await app.register(adminManageRoutes)

  // Imagens enviadas pelo painel.
  mkdirSync(join(config.dataDir, 'uploads'), { recursive: true })
  await app.register(fastifyStatic, { root: join(config.dataDir, 'uploads'), prefix: '/uploads/', decorateReply: false })

  // Frontend compilado (produção). Em desenvolvimento, o Vite serve o frontend e faz proxy de /v1.
  const dist = resolve(process.cwd(), 'dist')
  if (existsSync(join(dist, 'index.html'))) {
    await app.register(fastifyStatic, { root: dist, prefix: '/', wildcard: false })
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/v1/') || req.url.startsWith('/uploads/') || req.url.startsWith('/media/'))
        return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Rota não encontrada.', request_id: req.id } })
      return reply.type('text/html').sendFile('index.html', dist)
    })
  } else {
    app.setNotFoundHandler((req, reply) =>
      reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Rota não encontrada.', request_id: req.id } }),
    )
  }
  return app
}

/** Worker em processo: outbox (n8n) e expiração de Pix. Em escala, mover para processo separado (§8.2). */
export function startWorkers() {
  const outbox = setInterval(() => void processOutbox().catch((e) => console.error('[outbox]', e)), 5_000)
  const expire = setInterval(() => {
    try {
      expirePendingPayments()
    } catch (e) {
      console.error('[expire]', e)
    }
  }, 30_000)
  return () => {
    clearInterval(outbox)
    clearInterval(expire)
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)
if (isMain) {
  openDatabase()
  const seeded = seedIfEmpty()
  const app = await buildApp()
  startWorkers()
  await app.listen({ port: config.port, host: config.host })
  console.log(`\n  🍣 API Haru rodando em http://localhost:${config.port}`)
  if (seeded) console.log(`  Banco criado com dados de exemplo. Login: ${config.seedAdminEmail} / ${config.seedAdminPassword}`)
  if (!config.n8nWebhookUrl) console.log('  N8N_WEBHOOK_URL não configurada: eventos ficam registrados na outbox como SKIPPED.')
  console.log('')
}
