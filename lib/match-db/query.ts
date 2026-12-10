import Database from 'better-sqlite3'
import { spawn, type ChildProcess } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { matchDbPath, SCHEMA_NOTES } from './schema'
import { aliasHits } from '../searchAliasExpand'

export const MAX_ROWS = 500
export const QUERY_TIMEOUT_MS = 5000
export const MAX_CELL_CHARS = 65536
export const MAX_RESULT_CHARS = 5_000_000
const CHILD_CPU_SECONDS = 6
const CHILD_JS_HEAP_MB = 256
// Data-segment limit (KB). Enforced by Linux (the server); macOS ignores it,
// hence the 2>/dev/null. A runaway SQLite allocation then fails with "out of
// memory" inside the child instead of growing the host's memory use.
const CHILD_DATA_KB = 768 * 1024

export class QueryRejected extends Error {
  constructor(message: string) { super(message); this.name = 'QueryRejected' }
}

export interface QueryResult { columns: string[]; rows: unknown[][]; rowCount: number; truncated: boolean }
export interface SchemaTable { name: string; type: 'table' | 'view'; rows: number; columns: Array<{ name: string; type: string }> }
export interface SchemaDescription { builtAt: string; sourceVersion: string; tables: SchemaTable[]; notes: string }
export interface PlayerHit {
  provider: string; playerKey: string; name: string; club: string | null; country: string | null; birthYear: number | null; matches: number
  /** The club (สโมสร) on the BAT profile when checked; null when not checked or none. */
  profileClub: string | null
  /** Set when the player was found through a nickname: "ren → รวิณ". */
  nickname?: string
}

/** The runner script beside this module, or, once Next has bundled this
 *  module into .next/server (where __dirname no longer holds it), the copy in
 *  the repo under the working directory. */
export function queryRunnerPath(dir: string = __dirname, cwd: string = process.cwd()): string {
  const beside = path.join(dir, 'query-runner.cjs')
  return fs.existsSync(beside) ? beside : path.join(cwd, 'lib', 'match-db', 'query-runner.cjs')
}

/** Starts one query child under kernel limits, so it cannot outlive a dead
 *  parent (CPU-time rlimit: the parent's timer only works while the parent
 *  lives) or grow without bound (data-segment rlimit + V8 heap cap).
 *  Low CPU priority so it never competes with the site. */
export function startQueryRunner(): ChildProcess {
  const child = spawn('/bin/sh', ['-c', `ulimit -t ${CHILD_CPU_SECONDS}; ulimit -d ${CHILD_DATA_KB} 2>/dev/null; exec "$0" --max-old-space-size=${CHILD_JS_HEAP_MB} "$1"`, process.execPath, queryRunnerPath()], {
    // stderr ignored too: a child killed by its heap cap dumps a V8 stack.
    // The parent reports why it ended.
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    serialization: 'advanced',
  })
  try { if (child.pid) os.setPriority(child.pid, 10) } catch { /* not permitted: fine */ }
  return child
}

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
export type EntrySwitch = {
  fromClub: string; toClub: string
  lastAsFrom: string; lastTournamentAsFrom: string | null
  firstAsTo: string; firstTournamentAsTo: string | null
}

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

  /** A BAT player's entries since an ISO date, newest first: the name they
   *  entered under, its kind, the match day and the tournament. */
  affiliations(key: string, since: string): Array<{ club: string; kind: string; date: string; tournament: string }> {
    return this.handle().prepare(`
      SELECT mp.club, mp.club_kind AS kind, max(m.date) AS date, t.name AS tournament
      FROM match_players mp JOIN matches m ON m.id = mp.match_id JOIN tournaments t ON t.id = m.tournament_id
      WHERE mp.provider = 'bat' AND mp.player_key = ? AND mp.club IS NOT NULL AND mp.club_kind IS NOT NULL AND m.date >= ?
      GROUP BY m.tournament_id, mp.club
      ORDER BY date DESC`).all(key, since) as Array<{ club: string; kind: string; date: string; tournament: string }>
  }

  /** player_key → birth year, for one provider's players whose year is known. */
  birthYears(provider: string): Map<string, number> {
    const rows = this.handle()
      .prepare('SELECT player_key AS k, birth_year AS y FROM players WHERE provider = ? AND birth_year IS NOT NULL')
      .all(provider) as Array<{ k: string; y: number }>
    return new Map(rows.map(r => [r.k, r.y]))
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

  /** Players whose name contains `text`, or the full name of a nickname
   *  (`aliases`, the site's search aliases) that `text` calls up. Nickname
   *  hits come first. */
  /** One-way switches in a BAT player's club entry names, newest first. */
  entrySwitches(key: string): EntrySwitch[] {
    return this.handle().prepare(`
      SELECT from_club AS fromClub, to_club AS toClub, last_as_from AS lastAsFrom, last_tournament_as_from AS lastTournamentAsFrom,
        first_as_to AS firstAsTo, first_tournament_as_to AS firstTournamentAsTo
      FROM entry_club_switches WHERE player_key = ? ORDER BY first_as_to DESC, rowid DESC`).all(key) as EntrySwitch[]
  }

  /** A BAT player's recorded club moves, newest first. */
  clubChanges(key: string): Array<{ fromClub: string | null; toClub: string | null; noticedAt: string; previousCheckAt: string }> {
    return this.handle().prepare(`
      SELECT from_club AS fromClub, to_club AS toClub, noticed_at AS noticedAt, previous_check_at AS previousCheckAt
      FROM club_changes WHERE player_key = ? ORDER BY noticed_at DESC`).all(key) as Array<{ fromClub: string | null; toClub: string | null; noticedAt: string; previousCheckAt: string }>
  }

  /** The player with exactly this key, as findPlayer would return it. */
  playerByKey(provider: string, key: string): PlayerHit | null {
    const row = this.handle().prepare(`
      SELECT p.provider, p.player_key AS playerKey, p.display_name AS name, p.club, p.country, p.birth_year AS birthYear,
        p.profile_club AS profileClub,
        (SELECT count(*) FROM match_players mp WHERE mp.provider = p.provider AND mp.player_key = p.player_key) AS matches
      FROM players p WHERE p.provider = ? AND p.player_key = ?`).get(provider, key) as PlayerHit | undefined
    return row ?? null
  }

  findPlayer(text: string, limit = 10, aliases: Readonly<Record<string, string>> = {}): PlayerHit[] {
    const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase()
    const q = norm(text)
    if (!q) return []
    const nicknames = aliasHits(q, aliases).map(a => ({ label: `${a.key} → ${a.value}`, name: norm(a.value) })).filter(a => a.name)
    const like = (s: string) => `%${s.replace(/[\\%_]/g, c => `\\${c}`)}%`
    const byNickname = nicknames.map(() => `lower(p.display_name) LIKE ? ESCAPE '\\'`).join(' OR ') || '0'
    const hits = this.handle().prepare(`
      SELECT p.provider, p.player_key AS playerKey, p.display_name AS name, p.club, p.country, p.birth_year AS birthYear,
        p.profile_club AS profileClub,
        (SELECT count(*) FROM match_players mp WHERE mp.provider = p.provider AND mp.player_key = p.player_key) AS matches,
        (${byNickname}) AS viaNickname
      FROM players p
      WHERE lower(p.display_name) LIKE ? ESCAPE '\\' OR (${byNickname})
      ORDER BY viaNickname DESC, matches DESC, p.display_name
      LIMIT ?`).all(
      ...nicknames.map(n => like(n.name)), like(q), ...nicknames.map(n => like(n.name)), Math.max(1, Math.min(50, limit)),
    ) as Array<PlayerHit & { viaNickname: number }>
    return hits.map(({ viaNickname, ...hit }) => {
      const nickname = viaNickname ? nicknames.find(n => (hit.name || '').toLowerCase().includes(n.name))?.label : undefined
      return nickname ? { ...hit, nickname } : hit
    })
  }

  /** Runs one read-only statement in a child process, killed after
   *  QUERY_TIMEOUT_MS. At most MAX_ROWS rows come back. */
  async query(sql: string, params: unknown[] = []): Promise<QueryResult> {
    const body = checkReadOnlySql(sql)
    this.handle() // missing-file error, same message as the other calls
    return new Promise<QueryResult>((resolve, reject) => {
      const child = startQueryRunner()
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
      child.once('exit', (code, signal) => finish(() => reject(new Error(
        `query process exited (${signal ?? code}) without a result — probably too much memory or CPU; aggregate more or add a LIMIT`))))
      child.send({
        file: this.file, sql: body, params, maxRows: MAX_ROWS,
        maxCellChars: MAX_CELL_CHARS, maxResultChars: MAX_RESULT_CHARS,
      })
    })
  }
}
