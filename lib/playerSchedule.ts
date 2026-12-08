import type { MatchDay, MatchEntry, MatchScheduleGroup } from './types'

export type DaySchedules = Record<string, MatchScheduleGroup[]>
export type PlayerScheduleMatch = { day: MatchDay; match: MatchEntry; time: string; opponent: string }
export type PlayerSchedule = { next?: PlayerScheduleMatch; latest?: PlayerScheduleMatch; matchDates?: string[] }

export const playerNameKey = (name: string) =>
  name.replace(/\s*\[\d+(?:\s*\/\s*\d+)?\]\s*$/, '').trim().replace(/\s+/g, ' ').normalize('NFC').toLowerCase()

export function scheduleMatchKey(match: MatchEntry): string {
  return JSON.stringify([match.drawNum, match.draw, match.round,
    ...[match.team1, match.team2].map(side => side.map(p => p.playerId || playerNameKey(p.name)))])
}

function clock(raw: string | undefined) {
  const m = raw?.match(/\b(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?\b/i)
  if (!m) return ''
  const hour = m[3] ? (Number(m[1]) % 12) + (m[3].toUpperCase() === 'PM' ? 12 : 0) : Number(m[1])
  return `${String(hour).padStart(2, '0')}:${m[2]}`
}

export function scheduleMatchTime(match: MatchEntry, group: MatchScheduleGroup): string {
  return clock(match.scheduledTime) || (group.type === 'time' ? clock(group.time) : '')
    || clock(match.sequenceLabel)
}

export function findPlayerSchedule(
  days: readonly MatchDay[], schedules: DaySchedules, player: string, today: string,
  isLive: (match: MatchEntry, day: MatchDay) => boolean = () => false,
): PlayerSchedule {
  const name = playerNameKey(player)
  if (!name) return {}
  const next: PlayerScheduleMatch[] = []
  const latest: PlayerScheduleMatch[] = []
  const matchDates = new Set<string>()
  for (const day of days) {
    const iso = day.dateIso
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) continue
    for (const group of schedules[day.date] ?? []) {
      for (const match of group.matches) {
        const owns = (side: MatchEntry['team1']) => side.some(p => playerNameKey(p.name) === name)
        const opponent = owns(match.team1) ? match.team2 : owns(match.team2) ? match.team1 : null
        if (!opponent) continue
        matchDates.add(day.date)
        const time = scheduleMatchTime(match, group)
        const item = { day, match, time, opponent: opponent.map(p => p.name).join(' / ') }
        if (match.winner !== null || match.walkover || match.retired) latest.push(item)
        // Keep unresolved matches earlier today: schedules slip and an overdue
        // listing doesn't prove it is finished. Never promote unfinished past days.
        else if (iso >= today && !match.nowPlaying && !isLive(match, day)) next.push(item)
      }
    }
  }
  const dayOrder = (a: PlayerScheduleMatch, b: PlayerScheduleMatch) =>
    a.day.dateIso.localeCompare(b.day.dateIso)
  next.sort((a, b) => dayOrder(a, b) || (a.time || '99:99').localeCompare(b.time || '99:99'))
  latest.sort((a, b) => dayOrder(b, a) ||
    (b.match.resultAt ?? 0) - (a.match.resultAt ?? 0) || b.time.localeCompare(a.time))
  return { next: next[0], latest: latest[0], ...(matchDates.size ? { matchDates: Array.from(matchDates) } : {}) }
}
