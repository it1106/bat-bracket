/** @jest-environment node */
import { loadMyMatches } from '@/lib/myMatches'
import { readPlayerScheduleDay } from '@/lib/playerScheduleDays'
import type { PlayerFollow } from '@/lib/push/types'
import type { MatchEntry, MatchScheduleGroup } from '@/lib/types'

jest.mock('../lib/playerScheduleDays')

const today = { date: '20261208', dateIso: '2026-12-08', label: '8/12' }
const tomorrow = { date: '20261209', dateIso: '2026-12-09', label: '9/12' }
const past = { date: '20261207', dateIso: '2026-12-07', label: '7/12' }
const north = { id: 'NORTH', name: 'Northern Open' }
const city = { id: 'CITY', name: 'City Open' }
const globalFollow: PlayerFollow = { kind: 'player', playerId: '', tournamentId: '', slug: 'mali_arun', playerName: 'Mali Arun', addedAt: '' }
const localFollow: PlayerFollow = { kind: 'player', playerId: '3', tournamentId: 'CITY', playerName: 'Nida Phan', addedAt: '' }
const dayRead = jest.mocked(readPlayerScheduleDay)

function match(name: string, playerId: string, fields: Partial<MatchEntry> = {}): MatchEntry {
  return {
    draw: 'Girls Singles U17', drawNum: '12', round: 'QF',
    team1: [{ name, playerId }], team2: [{ name: 'Kanya', playerId: '5' }],
    winner: null, scores: [], court: '', walkover: false, retired: false, nowPlaying: false,
    ...fields,
  }
}

function dayGroups(groups: MatchScheduleGroup[]) {
  return { groups, response: new Response() }
}

beforeEach(() => {
  dayRead.mockReset()
  jest.spyOn(global, 'fetch').mockImplementation(async () =>
    Response.json({ days: [tomorrow, past, today], groups: [], currentDate: today.date }),
  )
})

afterEach(() => jest.restoreAllMocks())

it('takes the earliest upcoming match per player and respects the scope of older follows', async () => {
  dayRead.mockImplementation(async (id, date) => {
    if (id === north.id) return dayGroups([
      { type: 'time', time: '11:00', matches: [match('Mali Arun', '7'), match('Unrelated player', '3')] },
    ])
    if (date === today.date) return dayGroups([
      { type: 'time', time: '08:00', matches: [match('Mali Arun', '2', { winner: 1 })] },
      { type: 'time', time: '09:00', matches: [match('Mali Arun', '2', { nowPlaying: true })] },
      { type: 'court', court: 'Main Hall - 4', matches: [match('Mali Arun [1]', '2', { scheduledTime: '10:00', sequenceLabel: 'Not before 10:30 AM' })] },
    ])
    return dayGroups([
      { type: 'court', court: 'Court 5', matches: [match('Nida Phan', '3', {
        scheduledTime: '14:00', court: 'Court 5', sequenceLabel: 'Court and time TBA',
      })] },
    ])
  })

  const result = await loadMyMatches([north, city], [globalFollow, localFollow], today.dateIso, new AbortController().signal)
  expect(result.incomplete).toBe(false)
  expect(result.matches).toMatchObject([
    { playerKey: 'mali_arun', partner: '', event: 'Girls Singles U17', round: 'QF', tournament: city, time: '10:30', notBefore: true, court: { number: '4', venue: 'Main Hall' } },
    { playerKey: 'nida_phan', tournament: city, time: '', court: null },
  ])
  expect(dayRead).not.toHaveBeenCalledWith(city.id, past.date)
  expect(dayRead).not.toHaveBeenCalledWith(north.id, tomorrow.date)
})

it('keeps available schedules when another tournament could not be loaded', async () => {
  dayRead.mockImplementation(async id => {
    if (id === north.id) throw new Error('Unavailable')
    return dayGroups([{ type: 'time', time: '10:30', matches: [match('Mali Arun', '2')] }])
  })

  const result = await loadMyMatches([north, city], [globalFollow], today.dateIso, new AbortController().signal)
  expect(result.incomplete).toBe(true)
  expect(result.matches.map(item => item.tournament.id)).toEqual([city.id])
})

it('uses the event name and finds the doubles partner from the followed player’s side', async () => {
  dayRead.mockResolvedValue(dayGroups([{
    type: 'time', time: '15:00',
    matches: [match('Kanya Suriya', '5', {
      draw: 'GD U15 Group A', eventName: 'GD U15', round: 'Quarter final',
      team1: [{ name: 'Kanya Suriya', playerId: '5' }, { name: 'Fah Thong', playerId: '6' }],
      team2: [{ name: 'Ploy Chana', playerId: '4' }, { name: 'Nida Phan', playerId: '3' }],
    })],
  }]))

  const result = await loadMyMatches([city], [localFollow], today.dateIso, new AbortController().signal)
  expect(result.matches).toMatchObject([{
    player: 'Nida Phan', partner: 'Ploy Chana', opponent: 'Kanya Suriya / Fah Thong',
    event: 'GD U15', round: 'Quarter final',
  }])
})
