import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { config } from './config.ts'
import { migrations } from './migrations.ts'

// Camada de dados isolada. Toda a aplicação acessa o banco por aqui,
// o que permite trocar SQLite por PostgreSQL sem tocar nas regras de negócio (ver docs/adr/0001).

type Param = string | number | bigint | null | Uint8Array
export type Row = Record<string, unknown>

let database: DatabaseSync | null = null

export function openDatabase(file?: string) {
  if (database) return database
  const path = file ?? join(config.dataDir, config.databaseFile)
  if (path !== ':memory:') mkdirSync(config.dataDir, { recursive: true })
  database = new DatabaseSync(path)
  database.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;')
  migrate(database)
  return database
}

export function closeDatabase() {
  database?.close()
  database = null
}

function conn() {
  if (!database) throw new Error('Banco não inicializado')
  return database
}

function normalize(params: unknown[]): Param[] {
  return params.map((value) => {
    if (value === undefined) return null
    if (typeof value === 'boolean') return value ? 1 : 0
    if (value instanceof Date) return value.toISOString()
    if (value !== null && typeof value === 'object' && !(value instanceof Uint8Array)) return JSON.stringify(value)
    return value as Param
  })
}

export const db = {
  all<T = Row>(sql: string, ...params: unknown[]): T[] {
    return conn().prepare(sql).all(...normalize(params)) as T[]
  },
  get<T = Row>(sql: string, ...params: unknown[]): T | undefined {
    return conn().prepare(sql).get(...normalize(params)) as T | undefined
  },
  run(sql: string, ...params: unknown[]) {
    const result = conn().prepare(sql).run(...normalize(params))
    return { changes: Number(result.changes), lastId: Number(result.lastInsertRowid) }
  },
  exec(sql: string) {
    conn().exec(sql)
  },
  /** Insere um objeto como linha. Retorna o id gerado (rowid). */
  insert(table: string, values: Record<string, unknown>) {
    const keys = Object.keys(values)
    const sql = `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`
    return db.run(sql, ...keys.map((k) => values[k])).lastId
  },
  update(table: string, id: string | number, values: Record<string, unknown>, idColumn = 'id') {
    const keys = Object.keys(values)
    if (!keys.length) return 0
    const sql = `UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE ${idColumn} = ?`
    return db.run(sql, ...keys.map((k) => values[k]), id).changes
  },
}

let txDepth = 0
/**
 * Transação explícita. SQLite serializa escritas, portanto operações críticas
 * (confirmação, baixa de estoque, cupom, pagamento) são atômicas e livres de corrida.
 */
export function tx<T>(fn: () => T): T {
  if (txDepth > 0) {
    // Transação aninhada usa savepoint.
    const name = `sp_${txDepth}`
    conn().exec(`SAVEPOINT ${name}`)
    txDepth++
    try {
      const result = fn()
      conn().exec(`RELEASE ${name}`)
      return result
    } catch (error) {
      conn().exec(`ROLLBACK TO ${name}; RELEASE ${name}`)
      throw error
    } finally {
      txDepth--
    }
  }
  conn().exec('BEGIN IMMEDIATE')
  txDepth++
  try {
    const result = fn()
    conn().exec('COMMIT')
    return result
  } catch (error) {
    conn().exec('ROLLBACK')
    throw error
  } finally {
    txDepth--
  }
}

function migrate(database: DatabaseSync) {
  database.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)')
  const applied = new Set(
    (database.prepare('SELECT version FROM schema_migrations').all() as { version: number }[]).map((r) => r.version),
  )
  for (const migration of migrations) {
    if (applied.has(migration.version)) continue
    database.exec('BEGIN')
    try {
      database.exec(migration.sql)
      database.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(migration.version, new Date().toISOString())
      database.exec('COMMIT')
    } catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }
}

export function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== 'string' || !value) return fallback
  try {
    return JSON.parse(value) as T
  } catch {
    return fallback
  }
}
