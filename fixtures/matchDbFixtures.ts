import type { MatchEntry, PlayerIndexTournamentInput, MatchPlayer, MatchScore } from '@/lib/types'

export function match(p: {
  draw: string; round?: string; team1: MatchPlayer[]; team2: MatchPlayer[]
  winner: 1 | 2 | null; scores?: MatchScore[]; walkover?: boolean; retired?: boolean
  dateIso?: string; duration?: string; eventName?: string; scheduledTime?: string
}): MatchEntry {
  return {
    draw: p.draw, drawNum: '1', round: p.round ?? 'Final',
    team1: p.team1, team2: p.team2, winner: p.winner, scores: p.scores ?? [],
    court: 'Court 1', duration: p.duration, walkover: !!p.walkover, retired: !!p.retired,
    nowPlaying: false, dateIso: p.dateIso, eventName: p.eventName, scheduledTime: p.scheduledTime,
  }
}

export function tournament(id: string, name: string, dateIso: string, matches: MatchEntry[], clubs: Record<string, string> = {}): PlayerIndexTournamentInput {
  return {
    tournamentId: id, tournamentName: name, tournamentDateIso: dateIso, clubs,
    data: { days: [], currentDate: '', groups: [{ type: 'court', court: 'Court 1', matches }] } as never,
  }
}

export const SEEDED = 'ณณฐ ตระกูลสม [1]'
export const SEEDED_PLAIN = 'ณณฐ ตระกูลสม'
export const RETIRED_WINNER = 'กฤษิกร เชยกีวงศ์ [2]'

/** BAT: retired singles final, doubles walkover, one unresolved match.
 *  BWF: one XD match with a mixed-nation pair on side 1. */
export function fixtureInputs() {
  const bat = tournament('T-BAT-1', 'BAT Junior 2026', '2026-07-25', [
    match({
      draw: 'BS U19', round: 'Final', winner: 2, retired: true,
      team1: [{ name: SEEDED, playerId: '1438' }], team2: [{ name: RETIRED_WINNER, playerId: '1188' }],
      scores: [{ t1: 16, t2: 15 }], dateIso: '2026-07-30', duration: '21m', scheduledTime: '10:00',
    }),
    match({
      draw: 'GD U15', round: 'Semi final', winner: 1, walkover: true,
      team1: [{ name: 'สมหญิง ใจดี', playerId: '10' }, { name: 'มาลี สวยงาม', playerId: '11' }],
      team2: [{ name: 'ก ข', playerId: '12' }, { name: 'ค ง', playerId: '13' }],
      dateIso: '2026-07-29',
    }),
    match({
      draw: 'BS U15', round: 'R16', winner: null,
      team1: [{ name: 'Unplayed One', playerId: '20' }], team2: [{ name: 'Unplayed Two', playerId: '21' }],
      dateIso: '2026-07-31',
    }),
  ], { '1438': 'Club A', '1188': 'Club B', '10': 'Club C' })

  const bwf = tournament('T-BWF-1', 'BWF Juniors 2026', '2026-08-01', [
    match({
      draw: 'XD', eventName: 'XD-U19', round: 'QF', winner: 1,
      team1: [{ name: 'Somchai Dee', playerId: 'b1', country: 'THA' }, { name: 'Siti Aminah', playerId: 'b2', country: 'MAS' }],
      team2: [{ name: 'Kenji Sato', playerId: 'b3', country: 'JPN' }, { name: 'Yui Sato', playerId: 'b4', country: 'JPN' }],
      scores: [{ t1: 21, t2: 18 }, { t1: 19, t2: 21 }, { t1: 21, t2: 15 }], dateIso: '2026-08-02', duration: '1h 05m',
    }),
  ])
  return { bat, bwf }
}
