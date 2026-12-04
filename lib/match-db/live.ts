// Live schedule: today's and later matches of tournaments still being played,
// scheduled, on court or just finished. The match DB holds finished matches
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
import type { MatchEntry, MatchesData } from '../types'
import { isResolvedMatch, nameToSlug, normalizeRound, stripSeed } from '../playerIndex'
import { parseEventLabel, seedOf } from './build'

export type LiveStatus = 'scheduled' | 'in_progress' | 'finished'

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
}

const DATE_PREFIX = /^(\d{4}-\d{2}-\d{2})/

function timeOf(raw?: string): string | null {
  const m = /(\d{1,2}):(\d{2})/.exec(raw || '')
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : null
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
        const side = (team: MatchEntry['team1']): LivePlayer[] => (team || [])
          .filter(p => p.name && nameToSlug(p.name))
          .map(p => ({
            name: stripSeed(p.name).replace(/\s+/g, ' '),
            player_key: nameToSlug(p.name),
            seed: seedOf(p.name),
            club: (p.playerId && t.clubs?.[p.playerId]) || null,
            country: p.country ?? null,
          }))
        const scores = m.scores || []
        matches.push({
          provider: t.provider,
          tournament_id: t.id.toUpperCase(),
          tournament_name: t.name,
          date,
          scheduled_time: timeOf(m.scheduledTime),
          court: m.court || ('court' in g ? (g as { court?: string }).court ?? null : null),
          event_name: label,
          discipline,
          age_group: ageGroup,
          round: normalizeRound(m.round),
          status,
          side1: side(m.team1),
          side2: side(m.team2),
          winner_side: status === 'finished' ? m.winner : null,
          score_text: scores.map(s => `${s.t1}-${s.t2}`).join(' ') || null,
        })
      }
    }
  }
  matches.sort((a, b) => (a.date || '').localeCompare(b.date || '')
    || (a.scheduled_time || '99:99').localeCompare(b.scheduled_time || '99:99')
    || a.tournament_name.localeCompare(b.tournament_name))
  return { generatedAt: now.toISOString(), matches }
}

export interface LiveFilter {
  /** Part of a player's name (case and spacing ignored), or their player_key. */
  player?: string
  /** Part of the tournament's name or id. */
  tournament?: string
  status?: LiveStatus
  limit?: number
}

const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase()

export function filterLiveSchedule(s: LiveSchedule, f: LiveFilter): LiveMatch[] {
  const player = f.player ? norm(f.player) : ''
  const tournament = f.tournament ? norm(f.tournament) : ''
  const limit = Math.max(1, Math.min(500, f.limit ?? 100))
  return s.matches.filter(m => {
    if (f.status && m.status !== f.status) return false
    if (tournament && !norm(m.tournament_name).includes(tournament) && !m.tournament_id.toLowerCase().includes(tournament)) return false
    if (player && ![...m.side1, ...m.side2].some(p => norm(p.name).includes(player) || p.player_key === f.player!.trim())) return false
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
