import { createHash, randomBytes } from 'node:crypto'
import { db, tx } from '../db.ts'
import { badRequest } from '../lib/errors.ts'
import { nowIso } from '../lib/time.ts'
import { audit } from './audit.ts'
import type { Actor } from './context.ts'

// Imagens da loja guardadas no banco (tabela `media`). A loja referencia a imagem por /media/{id}.

export type StoreImageKind = 'logo' | 'hero'
type Mime = 'image/png' | 'image/jpeg' | 'image/webp'

const LIMITS: Record<StoreImageKind, { purpose: string; column: string; maxBytes: number; label: string }> = {
  logo: { purpose: 'STORE_LOGO', column: 'logo_url', maxBytes: 1024 * 1024, label: 'logo' },
  hero: { purpose: 'STORE_HERO', column: 'hero_image_url', maxBytes: 3 * 1024 * 1024, label: 'capa' },
}

export const MEDIA_PREFIX = '/media/'

/** Confere a assinatura binária do arquivo (não confia só no tipo declarado). */
function sniff(buf: Buffer): Mime | null {
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg'
  if (buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  return null
}

export function decodeImage(dataUrl: string, maxBytes: number, label: string) {
  const match = dataUrl.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/)
  if (!match) throw badRequest('INVALID_FILE', 'Envie uma imagem PNG, JPG ou WEBP.')
  const buffer = Buffer.from(match[2], 'base64')
  const mime = sniff(buffer)
  if (!mime || mime !== match[1]) throw badRequest('INVALID_FILE', 'O arquivo não é uma imagem PNG, JPG ou WEBP válida.')
  if (buffer.length > maxBytes)
    throw badRequest('FILE_TOO_LARGE', `A imagem de ${label} deve ter no máximo ${(maxBytes / 1024 / 1024).toLocaleString('pt-BR')} MB.`)
  return { buffer, mime }
}

function mediaIdFromUrl(url: string | null) {
  return url?.startsWith(MEDIA_PREFIX) ? url.slice(MEDIA_PREFIX.length) : null
}

/** Salva a imagem no banco, aponta a loja para ela e remove a imagem anterior. */
export function saveStoreImage(actor: Actor, kind: StoreImageKind, dataUrl: string) {
  const cfg = LIMITS[kind]
  const { buffer, mime } = decodeImage(dataUrl, cfg.maxBytes, cfg.label)
  return tx(() => {
    const store = db.get<Record<string, string | null>>(`SELECT ${cfg.column} url FROM stores WHERE id = ?`, actor.storeId)
    const previous = store?.url ?? null
    const id = `${Date.now().toString(36)}${randomBytes(10).toString('hex')}`
    db.insert('media', {
      id,
      store_id: actor.storeId,
      purpose: cfg.purpose,
      mime,
      size: buffer.length,
      sha256: createHash('sha256').update(buffer).digest('hex'),
      data: new Uint8Array(buffer),
      created_at: nowIso(),
    })
    const url = `${MEDIA_PREFIX}${id}`
    db.run(`UPDATE stores SET ${cfg.column} = ?, updated_at = ? WHERE id = ?`, url, nowIso(), actor.storeId)
    const oldId = mediaIdFromUrl(previous)
    if (oldId) db.run('DELETE FROM media WHERE id = ? AND store_id = ?', oldId, actor.storeId)
    audit(actor, `store.${kind}_upload`, 'store', actor.storeId, { url: previous }, { url, mime, size: buffer.length })
    return url
  })
}

export function removeStoreImage(actor: Actor, kind: StoreImageKind) {
  const cfg = LIMITS[kind]
  tx(() => {
    const store = db.get<Record<string, string | null>>(`SELECT ${cfg.column} url FROM stores WHERE id = ?`, actor.storeId)
    const previous = store?.url ?? null
    db.run(`UPDATE stores SET ${cfg.column} = NULL, updated_at = ? WHERE id = ?`, nowIso(), actor.storeId)
    const oldId = mediaIdFromUrl(previous)
    if (oldId) db.run('DELETE FROM media WHERE id = ? AND store_id = ?', oldId, actor.storeId)
    audit(actor, `store.${kind}_remove`, 'store', actor.storeId, { url: previous }, { url: null })
  })
}

export function getMedia(id: string) {
  if (!/^[a-z0-9]{10,60}$/.test(id)) return null
  return db.get<{ mime: string; data: Uint8Array; sha256: string }>('SELECT mime, data, sha256 FROM media WHERE id = ?', id) ?? null
}
