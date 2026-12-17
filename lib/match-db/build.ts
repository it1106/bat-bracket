import Database from 'better-sqlite3'
import type { PlayerIndexTournamentInput } from '@/lib/types'
import { nameToSlug, stripSeed, normalizeRound, isResolvedMatch } from '../playerIndex'
import { SCHEMA_SQL, MATCH_DB_SCHEMA_VERSION } from './schema'
import { classifyAffiliation } from '../current-club/affiliation-kind'
import type { ClubEntry } from '../current-club/cache'
import type { ClubChange } from '../current-club/changes'
import { AGE_GROUPS, POINTS_ROUNDS, pointsFor } from '../points/bat-points'
import type { BatEvent } from '../upcoming/bat-events'
import type { EventCategory } from '../upcoming/list'

export type MatchDbProvider = 'bat' | 'bwf'

export interface MatchDbInputs {
  byProvider: Partial<Record<MatchDbProvider, PlayerIndexTournamentInput[]>>
  /** upper-cased tournament id -> BAT level */
  levels: Record<string, number>
  /** identity map pairs, rejected ones already removed */
  links: Array<{ batSlug: string; bwfSlug: string }>
  /** upper-cased BAT tournament id -> that tournament's player id -> birth year ("2011") */
  batBirthYears?: Record<string, Record<string, string>>
  /** BWF player id -> date of birth (YYYY-MM-DD) */
  bwfDobs?: Record<string, string>
  /** Upcoming events with their level (null when unknown) or the category shown in its place. */
  upcoming?: Array<BatEvent & { level: number | null; category?: EventCategory | null }>
  /** match-DB player key -> the club on their BAT profile (lib/current-club). */
  profileClubs?: Record<string, ClubEntry>
  clubChanges?: ClubChange[]
  /** ISO date; events that ended before it are left out. Default: today in Asia/Bangkok. */
  today?: string
  sourceVersion: string
}

export function bangkokToday(now = new Date()): string {
  return new Date(now.getTime() + 7 * 3_600_000).toISOString().slice(0, 10)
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

export type PointsPerSet = 15 | 21 | 31

/** What a set is played to, read from the match's own scores: 21 (the
 *  standard, capped at 30), 15 (BAT junior events, up to 20-18 at deuce) or a
 *  single game to 31 (veterans' events). The last set of a retired match may
 *  be cut short, so it is not used as evidence. null when the scores are not
 *  points at all, such as a team tie's 3-2. */
export function pointsPerSet(scores: Array<{ t1: number; t2: number }>, retired: boolean): PointsPerSet | null {
  if (!scores.length) return null
  const hi = (s: { t1: number; t2: number }) => Math.max(s.t1, s.t2)
  if (scores.some(s => hi(s) >= 31)) return 31
  const evidence = retired ? scores.slice(0, -1) : scores
  if (!evidence.length) return 21
  if (evidence.some(s => hi(s) >= 15 && hi(s) <= 20)) return 15
  if (evidence.some(s => hi(s) >= 21)) return 21
  return null
}

/** The side that won a set, or null when it was not completed (cut short by a
 *  retirement) or the match's format is unknown. */
export function setWinner(t1: number, t2: number, target: PointsPerSet | null): 1 | 2 | null {
  if (target === null || t1 === t2) return null
  const hi = Math.max(t1, t2)
  const lead = Math.abs(t1 - t2)
  const cap = target === 31 ? 31 : target === 21 ? 30 : 21
  const done = hi >= cap || (hi >= target && lead >= 2)
  return done ? (t1 > t2 ? 1 : 2) : null
}

const SEED_RE = /^\s*[[(]([^\])]*)[\])]|[[(]([^\])]*)[\])]\s*$/
export function seedOf(raw: string): string | null {
  const m = SEED_RE.exec(raw || '')
  const v = m ? (m[1] ?? m[2] ?? '').trim() : ''
  return v || null
}

interface PlayerAcc {
  names: Map<string, number>; clubs: Map<string, number>; country: string | null
  years: Map<string, number>; dobs: Map<string, number>
}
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
      scheduled_time, court, duration_min, winner_side, walkover, retired, sets_played, points_per_set, score_text)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    const insSet = db.prepare('INSERT INTO match_sets (match_id, set_no, side1_points, side2_points, winner_side) VALUES (?, ?, ?, ?, ?)')
    const insMp = db.prepare(`INSERT INTO match_players (match_id, side, position, provider, player_key, name, seed, club, country, player_id, club_kind)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    const insPlayer = db.prepare(`INSERT INTO players (provider, player_key, display_name, club, country, linked_key, birth_year, dob, profile_club, profile_club_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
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
          const batYears = provider === 'bat' ? inputs.batBirthYears?.[tid] : undefined
          insTournament.run(tid, provider, t.tournamentName || t.tournamentId, t.tournamentDateIso || null, inputs.levels[tid] ?? null)
          for (const g of t.data.groups || []) {
            for (const m of g.matches || []) {
              if (!isResolvedMatch(m)) continue
              const label = m.eventName || m.draw || ''
              const { discipline, ageGroup } = parseEventLabel(label)
              const scores = m.scores || []
              const target = pointsPerSet(scores, !!m.retired)
              const info = insMatch.run(
                provider, tid, label, m.draw || null, m.drawNum || null, discipline, ageGroup, normalizeRound(m.round),
                m.dateIso || null, m.scheduledTime || null, m.court || null, parseDurationMinutes(m.duration),
                m.winner, m.walkover ? 1 : 0, m.retired ? 1 : 0, scores.length, target,
                scores.map(s => `${s.t1}-${s.t2}`).join(' ') || null,
              )
              const matchId = Number(info.lastInsertRowid)
              matchCount++
              scores.forEach((s, i) => insSet.run(matchId, i + 1, s.t1, s.t2, setWinner(s.t1, s.t2, target)))
              for (const side of [1, 2] as const) {
                const team = (side === 1 ? m.team1 : m.team2) || []
                team.forEach((p, position) => {
                  const key = nameToSlug(p.name)
                  if (!key) return
                  const club = p.playerId ? t.clubs[p.playerId] ?? null : null
                  // Collapse inner whitespace: upstream names sometimes carry double spaces.
                  const name = stripSeed(p.name).replace(/\s+/g, ' ')
                  insMp.run(matchId, side, position, provider, key, name, seedOf(p.name), club, p.country ?? null, p.playerId ?? null,
                    provider === 'bat' && club ? classifyAffiliation(club) : null)
                  let acc = accs.get(key)
                  if (!acc) { acc = { names: new Map(), clubs: new Map(), country: null, years: new Map(), dobs: new Map() }; accs.set(key, acc) }
                  bump(acc.names, name)
                  if (club) bump(acc.clubs, club)
                  if (p.playerId) {
                    const dob = provider === 'bwf' ? inputs.bwfDobs?.[p.playerId] : undefined
                    const year = provider === 'bat' ? batYears?.[p.playerId] : dob?.slice(0, 4)
                    if (dob && /^\d{4}-\d{2}-\d{2}$/.test(dob)) bump(acc.dobs, dob)
                    if (year && /^\d{4}$/.test(year)) bump(acc.years, year)
                  }
                  if (p.country && !acc.country) acc.country = p.country
                })
              }
            }
          }
        }
        const links = provider === 'bat' ? batToBwf : bwfToBat
        for (const [key, acc] of Array.from(accs.entries())) {
          const year = top(acc.years)
          const profile = inputs.profileClubs?.[key]
          insPlayer.run(provider, key, top(acc.names), top(acc.clubs), acc.country, links.get(key) ?? null,
            year ? Number(year) : null, top(acc.dobs),
            ...(provider === 'bat' && profile ? [profile.club, profile.fetchedAt] : [null, null]))
          playerCount++
        }
      }
      // A player linked to the other provider takes what that side knows and
      // this one does not (a BAT junior's full DOB from BWF, say). A DOB whose
      // year disagrees with this side's own birth year is not copied: the link
      // is probably wrong, and the two would contradict each other.
      db.exec(`UPDATE players SET
          birth_year = coalesce(birth_year, (SELECT o.birth_year FROM players o WHERE o.provider <> players.provider AND o.player_key = players.linked_key)),
          dob = coalesce(dob, (SELECT o.dob FROM players o WHERE o.provider <> players.provider AND o.player_key = players.linked_key
            AND (players.birth_year IS NULL OR substr(o.dob, 1, 4) = CAST(players.birth_year AS TEXT))))
        WHERE linked_key IS NOT NULL AND (birth_year IS NULL OR dob IS NULL)`)
      insertEntryClubSwitches(db)
      const insChange = db.prepare('INSERT INTO club_changes (player_key, from_club, to_club, noticed_at, previous_check_at) VALUES (?, ?, ?, ?, ?)')
      for (const c of inputs.clubChanges ?? []) insChange.run(c.playerKey, c.fromClub, c.toClub, c.noticedAt, c.previousCheckAt)
      const insUpcoming = db.prepare(`INSERT INTO upcoming_tournaments (name, start_date, end_date, venue, level, tournament_id, url, entry_deadline, category)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      const today = inputs.today ?? bangkokToday()
      for (const e of inputs.upcoming ?? []) {
        if (e.endDate < today) continue
        insUpcoming.run(e.name, e.startDate, e.endDate, e.venue || null, e.level, e.tournamentId, e.url, e.deadline ?? null, e.category ?? null)
      }
      const insPoints = db.prepare('INSERT INTO bat_points (level, age_group, round, points) VALUES (?, ?, ?, ?)')
      for (let level = 1; level <= 6; level++) {
        for (const age of AGE_GROUPS) for (const round of POINTS_ROUNDS) insPoints.run(level, age, round, pointsFor(level, age, round))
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

/** One-way switches between the club-kind names each BAT player entered
 *  under, in tournament order. X → Y counts only if the player never entered
 *  as X again afterwards and never as Y before, so A → B → A is no switch. */
function insertEntryClubSwitches(db: Database.Database): void {
  const rows = db.prepare(`
    SELECT mp.player_key AS k, m.tournament_id AS tid, t.name AS tname, min(m.date) AS d, mp.club AS c
    FROM match_players mp JOIN matches m ON m.id = mp.match_id JOIN tournaments t ON t.id = m.tournament_id
    WHERE mp.provider = 'bat' AND mp.club_kind = 'club' AND mp.club IS NOT NULL
    GROUP BY mp.player_key, m.tournament_id, mp.club
    ORDER BY mp.player_key, d, m.tournament_id`).all() as Array<{ k: string; tid: string; tname: string | null; d: string; c: string }>
  const ins = db.prepare(`INSERT INTO entry_club_switches
    (player_key, from_club, to_club, last_as_from, last_tournament_as_from, first_as_to, first_tournament_as_to)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
  type Run = { club: string; firstD: string; firstT: string | null; lastD: string; lastT: string | null }
  const flush = (key: string, runs: Run[]) => {
    for (let i = 0; i + 1 < runs.length; i++) {
      const from = runs[i], to = runs[i + 1]
      if (runs.slice(i + 1).some(r => r.club === from.club)) continue
      if (runs.slice(0, i + 1).some(r => r.club === to.club)) continue
      ins.run(key, from.club, to.club, from.lastD, from.lastT, to.firstD, to.firstT)
    }
  }
  let key: string | null = null
  let runs: Run[] = []
  for (const r of rows) {
    if (r.k !== key) { if (key !== null) flush(key, runs); key = r.k; runs = [] }
    const last = runs[runs.length - 1]
    if (last && last.club === r.c) { last.lastD = r.d; last.lastT = r.tname }
    else runs.push({ club: r.c, firstD: r.d, firstT: r.tname, lastD: r.d, lastT: r.tname })
  }
  if (key !== null) flush(key, runs)
}
