import { splitAssignedCourt } from './courtDisplay'
import { scheduleMatchKey, scheduleMatchTime } from './playerSchedule'
import { readPlayerScheduleDay } from './playerScheduleDays'
import { followSlug, isEverywhere } from './push/follows'
import type { PlayerFollow } from './push/types'
import type { MatchDay, MatchesData, MatchScheduleGroup, TournamentInfo } from './types'
import { courtIsTba, upcomingCourt } from './upcoming-match'

export type MyMatch = {
  player: string
  playerKey: string
  partner: string
  opponent: string
  event: string
  round: string
  tournament: TournamentInfo
  day: MatchDay
  time: string
  notBefore: boolean
  court: ReturnType<typeof splitAssignedCourt>
  key: string
}

const compareMatches = (a: MyMatch, b: MyMatch) =>
  a.day.dateIso.localeCompare(b.day.dateIso) ||
  (a.time || '99:99').localeCompare(b.time || '99:99') ||
  a.tournament.id.localeCompare(b.tournament.id) || a.key.localeCompare(b.key)

function collectDay(
  groups: MatchScheduleGroup[], tournament: TournamentInfo, day: MatchDay, follows: PlayerFollow[],
) {
  const found = new Map<string, MyMatch>()
  const seenFollows = new Set<PlayerFollow>()
  for (const group of groups) {
    for (const match of group.matches) {
      if (match.winner !== null || match.walkover || match.retired || match.nowPlaying) continue
      const sequence = match.sequenceLabel ?? ''
      const notBefore = /\bnot before\b/i.test(sequence)
      const time = /\btime\b.*\bTBA\b/i.test(sequence) ? '' : scheduleMatchTime(
        notBefore ? { ...match, scheduledTime: sequence } : match, group,
      )
      const court = courtIsTba(match.sequenceLabel) ? null : (
        splitAssignedCourt(upcomingCourt(match), true) ??
        splitAssignedCourt(group.type === 'court' ? group.court : '', true)
      )
      for (const [side, other] of [[match.team1, match.team2], [match.team2, match.team1]]) {
        for (const player of side) {
          const slug = followSlug(player.name)
          for (const follow of follows) {
            const matchesFollow = isEverywhere(follow)
              ? follow.slug === slug
              : !!player.playerId && follow.playerId === player.playerId
            if (!matchesFollow) continue
            seenFollows.add(follow)
            const playerKey = slug || `${tournament.id}:${player.playerId}`
            const item: MyMatch = {
              player: player.name,
              playerKey,
              partner: side.filter(teammate => teammate !== player).map(teammate => teammate.name).filter(Boolean).join(' / '),
              opponent: other.map(opponent => opponent.name).join(' / '),
              event: match.eventName?.trim() || match.draw.trim(),
              round: match.round,
              tournament, day, time, notBefore, court, key: scheduleMatchKey(match),
            }
            const previous = found.get(playerKey)
            if (!previous || compareMatches(item, previous) < 0) found.set(playerKey, item)
          }
        }
      }
    }
  }
  return { found, seenFollows }
}

async function readTournament(tournament: TournamentInfo, follows: PlayerFollow[], today: string, signal: AbortSignal) {
  const res = await fetch(`/api/matches?tournament=${encodeURIComponent(tournament.id)}`, { signal })
  if (!res.ok) throw new Error('Schedule unavailable')
  const schedule = await res.json() as MatchesData
  if (!Array.isArray(schedule.days)) throw new Error('Schedule unavailable')
  const days = schedule.days.filter(day => day.dateIso >= today)
    .sort((a, b) => a.dateIso.localeCompare(b.dateIso))
  const matches = new Map<string, MyMatch>()
  let incomplete = res.headers.get('X-Stale-Cache') === '1'
  const remaining = new Set(follows)
  for (const day of days) {
    if (signal.aborted) break
    try {
      const { groups, response } = await readPlayerScheduleDay(tournament.id, day.date)
      if (response.headers.get('X-Stale-Cache') === '1') incomplete = true
      const { found, seenFollows } = collectDay(groups, tournament, day, follows)
      for (const [key, item] of Array.from(found)) {
        if (!matches.has(key)) matches.set(key, item)
      }
      for (const follow of Array.from(seenFollows)) remaining.delete(follow)
      if (!remaining.size) break
    } catch {
      incomplete = true
    }
  }
  return { matches: Array.from(matches.values()), incomplete }
}

export async function loadMyMatches(
  tournaments: TournamentInfo[], follows: PlayerFollow[], today: string, signal: AbortSignal,
) {
  const matches = new Map<string, MyMatch>()
  let incomplete = false
  const queue = tournaments
    .filter(tournament => !tournament.done && tournament.provider !== 'bwf')
    .map(tournament => ({
      tournament,
      follows: follows.filter(follow => isEverywhere(follow) || follow.tournamentId.toUpperCase() === tournament.id.toUpperCase()),
    }))
    .filter(item => item.follows.length)
  async function scan() {
    while (queue.length && !signal.aborted) {
      const item = queue.shift()!
      try {
        const result = await readTournament(item.tournament, item.follows, today, signal)
        if (result.incomplete) incomplete = true
        for (const match of result.matches) {
          const previous = matches.get(match.playerKey)
          if (!previous || compareMatches(match, previous) < 0) matches.set(match.playerKey, match)
        }
      } catch {
        incomplete = true
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(queue.length, 3) }, scan))
  return { matches: Array.from(matches.values()).sort(compareMatches), incomplete }
}
