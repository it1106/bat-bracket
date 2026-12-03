import Database from 'better-sqlite3'
import type { PlayerIndexTournamentInput } from '@/lib/types'
import { nameToSlug, stripSeed, normalizeRound, isResolvedMatch } from '@/lib/playerIndex'
import { SCHEMA_SQL, MATCH_DB_SCHEMA_VERSION } from './schema'

export type MatchDbProvider = 'bat' | 'bwf'

export interface MatchDbInputs {
  byProvider: Partial<Record<MatchDbProvider, PlayerIndexTournamentInput[]>>
  /** upper-cased tournament id -> BAT level */
  levels: Record<string, number>
  /** identity map pairs, rejected ones already removed */
  links: Array<{ batSlug: string; bwfSlug: string }>
  sourceVersion: string
}

type Discipline = 'MS' | 'WS' | 'MD' | 'WD' | 'XD'
const DISCIPLINE_CODES: Record<string, Discipline> = {
  BS: 'MS', MS: 'MS', GS: 'WS', WS: 'WS', BD: 'MD', MD: 'MD', GD: 'WD', WD: 'WD', XD: 'XD',
}

export function parseEventLabel(label: string): { discipline: Discipline | null; ageGroup: string | null } {
  const s = (label || '').trim()
  const discipline = DISCIPLINE_CODES[s.slice(0, 2).toUpperCase()] ?? null
  const age = /U\s*-?\s*(\d{2})/i.exec(s)
  return { discipline, ageGroup: age ? `U${age[1]}` : null }
}

export function parseDurationMinutes(raw?: string): number | null {
  if (!raw) return null
  const h = /(\d+)\s*h/i.exec(raw)
  const m = /(\d+)\s*m/i.exec(raw)
  if (!h && !m) return null
  return (h ? Number(h[1]) * 60 : 0) + (m ? Number(m[1]) : 0)
}

const SEED_RE = /^\s*[[(]([^\])]*)[\])]|[[(]([^\])]*)[\])]\s*$/
function seedOf(raw: string): string | null {
  const m = SEED_RE.exec(raw || '')
  const v = m ? (m[1] ?? m[2] ?? '').trim() : ''
  return v || null
}

interface PlayerAcc { names: Map<string, number>; clubs: Map<string, number>; country: string | null }
function bump(map: Map<string, number>, key: string): void { map.set(key, (map.get(key) || 0) + 1) }
function top(map: Map<string, number>): string | null {
  let best: string | null = null, n = -1
  for (const [k, v] of Array.from(map.entries())) if (v > n) { best = k; n = v }
  return best
}

/** Writes a complete match DB to `file` (which must not exist yet) in one
 *  transaction. Synchronous: the caller decides where it runs. */
export function writeMatchDb(file: string, inputs: MatchDbInputs): { matches: number; players: number } {
  const db = new Database(file)
  try {
    db.pragma('journal_mode = DELETE')
    db.exec(SCHEMA_SQL)
    const insTournament = db.prepare('INSERT OR REPLACE INTO tournaments (id, provider, name, start_date, level) VALUES (?, ?, ?, ?, ?)')
    const insMatch = db.prepare(`INSERT INTO matches (provider, tournament_id, event_name, draw, draw_num, discipline, age_group, round, date,
      scheduled_time, court, duration_min, winner_side, walkover, retired, sets_played, score_text)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    const insSet = db.prepare('INSERT INTO match_sets (match_id, set_no, side1_points, side2_points) VALUES (?, ?, ?, ?)')
    const insMp = db.prepare(`INSERT INTO match_players (match_id, side, position, provider, player_key, name, seed, club, country)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    const insPlayer = db.prepare('INSERT INTO players (provider, player_key, display_name, club, country, linked_key) VALUES (?, ?, ?, ?, ?, ?)')
    const insMeta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)')

    const batToBwf = new Map(inputs.links.map(l => [l.batSlug, l.bwfSlug]))
    const bwfToBat = new Map(inputs.links.map(l => [l.bwfSlug, l.batSlug]))
    let matchCount = 0
    let playerCount = 0

    db.transaction(() => {
      for (const provider of ['bat', 'bwf'] as const) {
        const accs = new Map<string, PlayerAcc>()
        for (const t of inputs.byProvider[provider] || []) {
          const tid = t.tournamentId.toUpperCase()
          insTournament.run(tid, provider, t.tournamentName || t.tournamentId, t.tournamentDateIso || null, inputs.levels[tid] ?? null)
          for (const g of t.data.groups || []) {
            for (const m of g.matches || []) {
              if (!isResolvedMatch(m)) continue
              const label = m.eventName || m.draw || ''
              const { discipline, ageGroup } = parseEventLabel(label)
              const scores = m.scores || []
              const info = insMatch.run(
                provider, tid, label, m.draw || null, m.drawNum || null, discipline, ageGroup, normalizeRound(m.round),
                m.dateIso || null, m.scheduledTime || null, m.court || null, parseDurationMinutes(m.duration),
                m.winner, m.walkover ? 1 : 0, m.retired ? 1 : 0, scores.length,
                scores.map(s => `${s.t1}-${s.t2}`).join(' ') || null,
              )
              const matchId = Number(info.lastInsertRowid)
              matchCount++
              scores.forEach((s, i) => insSet.run(matchId, i + 1, s.t1, s.t2))
              for (const side of [1, 2] as const) {
                const team = (side === 1 ? m.team1 : m.team2) || []
                team.forEach((p, position) => {
                  const key = nameToSlug(p.name)
                  if (!key) return
                  const club = p.playerId ? t.clubs[p.playerId] ?? null : null
                  // Collapse inner whitespace: upstream names sometimes carry double spaces.
                  const name = stripSeed(p.name).replace(/\s+/g, ' ')
                  insMp.run(matchId, side, position, provider, key, name, seedOf(p.name), club, p.country ?? null)
                  let acc = accs.get(key)
                  if (!acc) { acc = { names: new Map(), clubs: new Map(), country: null }; accs.set(key, acc) }
                  bump(acc.names, name)
                  if (club) bump(acc.clubs, club)
                  if (p.country && !acc.country) acc.country = p.country
                })
              }
            }
          }
        }
        const links = provider === 'bat' ? batToBwf : bwfToBat
        for (const [key, acc] of Array.from(accs.entries())) {
          insPlayer.run(provider, key, top(acc.names), top(acc.clubs), acc.country, links.get(key) ?? null)
          playerCount++
        }
      }
      insMeta.run('source_version', inputs.sourceVersion)
      insMeta.run('schema_version', String(MATCH_DB_SCHEMA_VERSION))
      insMeta.run('built_at', new Date().toISOString())
      insMeta.run('match_count', String(matchCount))
    })()
    return { matches: matchCount, players: playerCount }
  } finally {
    db.close()
  }
}
