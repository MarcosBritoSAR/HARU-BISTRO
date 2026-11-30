import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// Carrega .env simples (sem dependência externa). Variáveis já definidas no ambiente têm prioridade.
const envPath = resolve(process.cwd(), '.env')
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
    if (!match || line.trim().startsWith('#')) continue
    const [, key, raw] = match
    if (process.env[key] === undefined) process.env[key] = raw.replace(/^['"]|['"]$/g, '')
  }
}

const env = process.env
const isProd = env.NODE_ENV === 'production'

export const config = {
  isProd,
  port: Number(env.PORT ?? 3333),
  host: env.HOST ?? '0.0.0.0',
  dataDir: resolve(process.cwd(), env.DATA_DIR ?? 'data'),
  databaseFile: env.DATABASE_FILE ?? 'sushi.db',
  publicUrl: env.PUBLIC_URL ?? 'http://localhost:5173',
  /** Mostrar código OTP na resposta da API (apenas desenvolvimento, sem provedor de SMS/WhatsApp). */
  devExposeOtp: env.DEV_EXPOSE_OTP ? env.DEV_EXPOSE_OTP === 'true' : !isProd,
  /** Segredo para assinar webhooks do gateway simulado. */
  paymentWebhookSecret: env.PAYMENT_WEBHOOK_SECRET ?? 'dev-payment-secret',
  /** URL do webhook do n8n que recebe eventos da outbox. Vazio = eventos ficam registrados e marcados como SKIPPED. */
  n8nWebhookUrl: env.N8N_WEBHOOK_URL ?? '',
  /** Segredo usado para assinar eventos enviados ao n8n (header X-Signature) e autenticar chamadas do n8n. */
  n8nSecret: env.N8N_SECRET ?? 'dev-n8n-secret',
  pixExpirationMinutes: Number(env.PIX_EXPIRATION_MINUTES ?? 15),
  sessionDays: Number(env.SESSION_DAYS ?? 7),
  customerSessionDays: Number(env.CUSTOMER_SESSION_DAYS ?? 30),
  seedAdminEmail: env.SEED_ADMIN_EMAIL ?? 'admin@haru.local',
  seedAdminPassword: env.SEED_ADMIN_PASSWORD ?? 'admin123',
}
