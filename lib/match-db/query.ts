import Database from 'better-sqlite3'
import { fork } from 'child_process'
import fs from 'fs'
import path from 'path'
import { matchDbPath, SCHEMA_NOTES } from './schema'

export const MAX_ROWS = 500
export const QUERY_TIMEOUT_MS = 5000

export class QueryRejected extends Error {
  constructor(message: string) { super(message); this.name = 'QueryRejected' }
}

export interface QueryResult { columns: string[]; rows: unknown[][]; rowCount: number; truncated: boolean }
export interface SchemaTable { name: string; type: 'table' | 'view'; rows: number; columns: Array<{ name: string; type: string }> }
export interface SchemaDescription { builtAt: string; sourceVersion: string; tables: SchemaTable[]; notes: string }
export interface PlayerHit { provider: string; playerKey: string; name: string; club: string | null; country: string | null; matches: number }

const RUNNER = path.join(__dirname, 'query-runner.cjs')

/** Strips comments and one trailing semicolon, then allows exactly one
 *  statement that starts with SELECT or WITH. The runner still checks that
 *  SQLite itself classes it as read-only, and the DB is opened read-only. */
export function checkReadOnlySql(sql: string): string {
  const body = sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .trim()
    .replace(/;\s*$/, '')
    .trim()
  if (!body) throw new QueryRejected('empty query')
  if (body.includes(';')) throw new QueryRejected('only one statement per query')
  if (!/^(SELECT|WITH)\b/i.test(body)) throw new QueryRejected('only SELECT / WITH queries are allowed')
  return body
}

/** Read-only access to the match DB. Reopens the file whenever it has been
 *  replaced (the builder renames a fresh file over it). */
export class MatchDbReader {
  private db: Database.Database | null = null
  private openedIno = -1
  private openedMtime = -1

  constructor(private readonly file: string = matchDbPath()) {}

  private handle(): Database.Database {
    let st: fs.Stats
    try {
      st = fs.statSync(this.file)
    } catch {
      this.close()
      throw new Error(`match DB not built yet (${this.file}) — run \`npx tsx scripts/build-match-db.ts\` on the server`)
    }
    if (!this.db || st.ino !== this.openedIno || st.mtimeMs !== this.openedMtime) {
      this.close()
      this.db = new Database(this.file, { readonly: true, fileMustExist: true })
      this.db.pragma('query_only = ON')
      this.openedIno = st.ino
      this.openedMtime = st.mtimeMs
    }
    return this.db
  }

  close(): void {
    if (this.db) { this.db.close(); this.db = null }
  }

  describeSchema(): SchemaDescription {
    const db = this.handle()
    const meta = Object.fromEntries(
      (db.prepare('SELECT key, value FROM meta').all() as Array<{ key: string; value: string }>).map(r => [r.key, r.value]),
    )
    const objects = db.prepare(
      "SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY type, name",
    ).all() as Array<{ name: string; type: 'table' | 'view' }>
    const tables = objects.map(o => ({
      name: o.name,
      type: o.type,
      rows: (db.prepare(`SELECT count(*) AS n FROM "${o.name}"`).get() as { n: number }).n,
      columns: (db.prepare(`PRAGMA table_info("${o.name}")`).all() as Array<{ name: string; type: string }>)
        .map(c => ({ name: c.name, type: c.type })),
    }))
    return { builtAt: meta.built_at ?? '', sourceVersion: meta.source_version ?? '', tables, notes: SCHEMA_NOTES }
  }

  findPlayer(text: string, limit = 10): PlayerHit[] {
    const q = text.trim().replace(/\s+/g, ' ').toLowerCase()
    if (!q) return []
    const like = `%${q.replace(/[\\%_]/g, c => `\\${c}`)}%`
    return this.handle().prepare(`
      SELECT p.provider, p.player_key AS playerKey, p.display_name AS name, p.club, p.country,
        (SELECT count(*) FROM match_players mp WHERE mp.provider = p.provider AND mp.player_key = p.player_key) AS matches
      FROM players p
      WHERE lower(p.display_name) LIKE ? ESCAPE '\\'
      ORDER BY matches DESC, p.display_name
      LIMIT ?`).all(like, Math.max(1, Math.min(50, limit))) as PlayerHit[]
  }

  /** Runs one read-only statement in a child process, killed after
   *  QUERY_TIMEOUT_MS. At most MAX_ROWS rows come back. */
  async query(sql: string, params: unknown[] = []): Promise<QueryResult> {
    const body = checkReadOnlySql(sql)
    this.handle() // missing-file error, same message as the other calls
    return new Promise<QueryResult>((resolve, reject) => {
      const child = fork(RUNNER, [], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'], serialization: 'advanced' })
      let settled = false
      const finish = (fn: () => void) => { if (!settled) { settled = true; clearTimeout(timer); fn() } }
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        finish(() => reject(new Error(`query stopped after ${QUERY_TIMEOUT_MS / 1000} s — narrow it down or add a LIMIT`)))
      }, QUERY_TIMEOUT_MS)
      child.once('message', (msg: { ok: boolean; result?: QueryResult; error?: string }) => {
        finish(() => {
          if (msg.ok && msg.result) resolve(msg.result)
          else if (msg.error && /read-only/.test(msg.error)) reject(new QueryRejected(msg.error))
          else reject(new Error(msg.error || 'query failed'))
        })
      })
      child.once('error', err => finish(() => reject(err)))
      child.once('exit', code => finish(() => reject(new Error(`query process exited (${code}) without a result`))))
      child.send({ file: this.file, sql: body, params, maxRows: MAX_ROWS })
    })
  }
}
