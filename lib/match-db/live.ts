// Live schedule: today's and later matches of tournaments still being played,
// scheduled, on court or just finished, plus the match-ups their published
// brackets already show but the order of play does not list yet. The match DB holds finished matches
// only and is rebuilt at most hourly, so it cannot answer "who does X play
// next". The app's schedule warmer (instrumentation.ts) writes this snapshot
// every few minutes from schedules it has already fetched, and the
// batmatch-db MCP server reads it on each call.
//
// Relative imports only: the MCP server loads this file over SSH from /root,
// where tsconfig path aliases do not resolve.
import { randomBytes } from 'crypto'
import fs from 'fs'
import path from 'path'
import type { BracketRound, MatchEntry, MatchesData, MatchPlayer } from '../types'
import { isResolvedMatch, nameToSlug, normalizeRound, stripSeed } from '../playerIndex'
import { parseEventLabel, seedOf } from './build'
import { expandAliasTerm } from '../searchAliasExpand'

/** not_scheduled: the bracket has the match-up (or one side of it) but no
 *  time or court yet. */
export type LiveStatus = 'scheduled' | 'in_progress' | 'finished' | 'not_scheduled'

export interface LivePlayer {
  name: string
  /** Same key as players.player_key in the match DB (with this match's provider). */
  player_key: string
  seed: string | null
  club: string | null
  country: string | null
}

export interface LiveMatch {
  provider: 'bat' | 'bwf'
  tournament_id: string
  tournament_name: string
  date: string | null
  scheduled_time: string | null
  court: string | null
  event_name: string
  discipline: string | null
  age_group: string | null
  round: string
  status: LiveStatus
  side1: LivePlayer[]
  side2: LivePlayer[]
  winner_side: 1 | 2 | null
  score_text: string | null
  /** schedule: the order of play. bracket: the draw, for a match-up the order of play does not list. */
  source: 'schedule' | 'bracket'
  /** For an open bracket slot: the match whose winner fills it. */
  side1_from?: { side1: LivePlayer[]; side2: LivePlayer[] }
  side2_from?: { side1: LivePlayer[]; side2: LivePlayer[] }
}

export interface LiveSchedule {
  generatedAt: string
  matches: LiveMatch[]
}

export interface LiveTournament {
  id: string
  provider: 'bat' | 'bwf'
  name: string
  data: MatchesData
  /** BAT player id -> club */
  clubs?: Record<string, string>
  /** The tournament's draws as their brackets show them (lib/scraper parseBracketRounds, ./bk-rounds). */
  brackets?: Array<{ drawNum: string; drawName: string; rounds: BracketRound[] }>
}

const DATE_PREFIX = /^(\d{4}-\d{2}-\d{2})/

function timeOf(raw?: string): string | null {
  const m = /(\d{1,2}):(\d{2})/.exec(raw || '')
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : null
}

function livePlayers(team: MatchPlayer[] | undefined, clubs: Record<string, string> | undefined, rowSeed?: string): LivePlayer[] {
  return (team || [])
    .filter(p => p.name && nameToSlug(p.name))
    .map((p, i) => ({
      name: stripSeed(p.name).replace(/\s+/g, ' '),
      player_key: nameToSlug(p.name),
      seed: seedOf(p.name) ?? (i === 0 && rowSeed ? rowSeed : null),
      club: (p.playerId && clubs?.[p.playerId]) || null,
      country: p.country ?? null,
    }))
}

const matchUpKey = (a: LivePlayer[], b: LivePlayer[]) => [...a, ...b].map(p => p.player_key).sort().join('|')

/** "20/6/2569" (BAT, Buddhist era) -> "2026-06-20". */
function isoFromBatDate(raw?: string): string | null {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec((raw || '').trim())
  if (!m) return null
  const year = Number(m[3]) > 2400 ? Number(m[3]) - 543 : Number(m[3])
  return `${year}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`
}

function statusOf(m: MatchEntry): LiveStatus {
  if (isResolvedMatch(m)) return 'finished'
  return m.nowPlaying ? 'in_progress' : 'scheduled'
}

/** Today's and later matches of `tournaments`, ordered by date and time.
 *  BWF times carry their own date; a BAT schedule holds one day, its current
 *  one. */
export function buildLiveSchedule(tournaments: LiveTournament[], todayIso: string, now = new Date()): LiveSchedule {
  const matches: LiveMatch[] = []
  for (const t of tournaments) {
    const currentIso = t.data.days?.find(d => d.date === t.data.currentDate)?.dateIso || null
    for (const g of t.data.groups || []) {
      for (const m of g.matches || []) {
        const date = DATE_PREFIX.exec(m.scheduledTime || '')?.[1] ?? m.dateIso ?? currentIso
        if (!date || date < todayIso) continue
        const status = statusOf(m)
        const label = m.eventName || m.draw || ''
        const { discipline, ageGroup } = parseEventLabel(label)
        const scores = m.scores || []
        matches.push({
          provider: t.provider,
          tournament_id: t.id.toUpperCase(),
          tournament_name: t.name,
          date,
          // A day grouped by start time puts the time on the group, not the match.
          scheduled_time: timeOf(m.scheduledTime) ?? (g.type === 'time' ? timeOf((g as { time?: string }).time) : null),
          court: m.court || ('court' in g ? (g as { court?: string }).court ?? null : null),
          event_name: label,
          discipline,
          age_group: ageGroup,
          round: normalizeRound(m.round),
          status,
          side1: livePlayers(m.team1, t.clubs),
          side2: livePlayers(m.team2, t.clubs),
          winner_side: status === 'finished' ? m.winner : null,
          score_text: scores.map(s => `${s.t1}-${s.t2}`).join(' ') || null,
          source: 'schedule',
        })
      }
    }
    matches.push(...bracketMatchUps(t, todayIso, new Set(matches
      .filter(m => m.tournament_id === t.id.toUpperCase())
      .map(m => matchUpKey(m.side1, m.side2)))))
  }
  // Undated bracket match-ups last, in bracket order (the sort is stable).
  matches.sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999')
    || (a.scheduled_time || '99:99').localeCompare(b.scheduled_time || '99:99')
    || a.tournament_name.localeCompare(b.tournament_name))
  return { generatedAt: now.toISOString(), matches }
}

/** Undecided bracket matches with at least one side known, except those the
 *  order of play already lists (`listed`: their match-up keys). */
function bracketMatchUps(t: LiveTournament, todayIso: string, listed: Set<string>): LiveMatch[] {
  const out: LiveMatch[] = []
  for (const draw of t.brackets || []) {
    const { discipline, ageGroup } = parseEventLabel(draw.drawName)
    draw.rounds.forEach((round, r) => round.matches.forEach((slot, i) => {
      if (slot.winner) return
      const side1 = livePlayers(slot.teams[0], t.clubs, slot.seeds[0])
      const side2 = livePlayers(slot.teams[1], t.clubs, slot.seeds[1])
      if (!side1.length && !side2.length) return
      if (side1.length && side2.length && listed.has(matchUpKey(side1, side2))) return
      const date = isoFromBatDate(slot.date)
      if (date && date < todayIso) return
      const time = timeOf(slot.time)
      const from = (j: 0 | 1) => {
        const feeder = draw.rounds[r - 1]?.matches[2 * i + j]
        if (!feeder || feeder.winner || (!feeder.teams[0].length && !feeder.teams[1].length)) return undefined
        return { side1: livePlayers(feeder.teams[0], t.clubs, feeder.seeds[0]), side2: livePlayers(feeder.teams[1], t.clubs, feeder.seeds[1]) }
      }
      const side1From = side1.length ? undefined : from(0)
      const side2From = side2.length ? undefined : from(1)
      out.push({
        provider: t.provider,
        tournament_id: t.id.toUpperCase(),
        tournament_name: t.name,
        date,
        scheduled_time: time,
        court: slot.court || null,
        event_name: draw.drawName,
        discipline,
        age_group: ageGroup,
        round: normalizeRound(round.name),
        status: date && time ? 'scheduled' : 'not_scheduled',
        side1,
        side2,
        winner_side: null,
        score_text: null,
        source: 'bracket',
        ...(side1From && { side1_from: side1From }),
        ...(side2From && { side2_from: side2From }),
      })
    }))
  }
  return out
}

export interface LiveFilter {
  /** Part of a player's name (case and spacing ignored), or their player_key. */
  player?: string
  /** Part of the tournament's name or id. */
  tournament?: string
  status?: LiveStatus
  /** A player's country code (e.g. THA): matches with a player from it on either side. BWF events carry countries; BAT ones do not. */
  country?: string
  limit?: number
}

const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase()

/** `aliases` (the site's search aliases) let `f.player` be a nickname: it
 *  then also matches the full names its aliases give. */
export function filterLiveSchedule(s: LiveSchedule, f: LiveFilter, aliases: Readonly<Record<string, string>> = {}): LiveMatch[] {
  const player = f.player ? norm(f.player) : ''
  const names = player ? Array.from(new Set(expandAliasTerm(player, aliases).map(norm).filter(Boolean))) : []
  const tournament = f.tournament ? norm(f.tournament) : ''
  const country = f.country?.trim().toUpperCase() || ''
  const limit = Math.max(1, Math.min(500, f.limit ?? 100))
  return s.matches.filter(m => {
    if (f.status && m.status !== f.status) return false
    if (tournament && !norm(m.tournament_name).includes(tournament) && !m.tournament_id.toLowerCase().includes(tournament)) return false
    const everyone = [m.side1, m.side2, m.side1_from?.side1, m.side1_from?.side2, m.side2_from?.side1, m.side2_from?.side2]
      .flatMap(x => x ?? [])
    if (country && ![...m.side1, ...m.side2].some(p => (p.country || '').toUpperCase() === country)) return false
    if (player && !everyone.some(p => names.some(n => norm(p.name).includes(n)) || p.player_key === f.player!.trim())) return false
    return true
  }).slice(0, limit)
}

/** The snapshot sits next to the match DB. */
export function liveSchedulePath(dbFile: string): string {
  return path.join(path.dirname(dbFile), 'live-schedule.json')
}

export function readLiveSchedule(file: string): LiveSchedule | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as LiveSchedule
  } catch {
    return null
  }
}

/** Written whole and renamed into place, so a reader never sees half a file. */
export function writeLiveSchedule(file: string, s: LiveSchedule): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify(s))
    fs.renameSync(tmp, file)
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}
