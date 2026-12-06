import { findPlayerSchedule } from '@/lib/playerSchedule'
import type { MatchDay, MatchEntry, MatchScheduleGroup } from '@/lib/types'

const name = 'ภานุรุจ แก้ววิมล'
const match = (patch: Partial<MatchEntry> = {}): MatchEntry => ({
  draw: 'BS U11', drawNum: '1', round: 'R16', court: 'Court 2',
  team1: [{ name: name + ' [7]', playerId: 'one' }],
  team2: [{ name: 'Opponent', playerId: 'two' }],
  winner: null, walkover: false, nowPlaying: false, retired: false, scores: [], ...patch,
})
const days: MatchDay[] = ['2026-12-05', '2026-12-06', '2026-12-07'].map(dateIso => ({
  date: dateIso, dateIso, label: dateIso.slice(8, 10) + '/12',
}))
const time = (time: string, ...matches: MatchEntry[]): MatchScheduleGroup => ({ type: 'time', time, matches })

it('looks beyond the viewed day, recognizes a Thai seeded name, and orders scheduled matches by time', () => {
  const schedules = {
    '2026-12-05': [time('8:00', match())],
    '2026-12-06': [],
    '2026-12-07': [
      time('2:00 PM', match(), match({ nowPlaying: true })),
      time('9:00 AM', match({ draw: 'XD U13' })),
      time('08:00', match({ walkover: true })),
    ],
  }
  const { next } = findPlayerSchedule(days, schedules, name, '2026-12-06')
  expect(next).toMatchObject({ day: days[2], time: '09:00', opponent: 'Opponent', match: { draw: 'XD U13' } })
})

it('returns the latest completed result without treating live or past unfinished matches as upcoming', () => {
  const done = match({ winner: 2, resultAt: 55 })
  const schedules = {
    '2026-12-05': [time('14:00', done, match())],
    '2026-12-06': [time('9:00', match())],
  }
  const { next, latest } = findPlayerSchedule(days, schedules, name, '2026-12-06', () => true)
  expect(next).toBeUndefined()
  expect(latest).toMatchObject({ day: days[0], match: done })
  expect(findPlayerSchedule(days, schedules, 'ภานุรุจ', '2026-12-06')).toEqual({})
})
