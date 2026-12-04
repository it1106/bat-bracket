import fs from 'fs'
import os from 'os'
import path from 'path'
import type { MatchesData } from '@/lib/types'
import { buildLiveSchedule, filterLiveSchedule, readLiveSchedule, writeLiveSchedule, liveSchedulePath } from '@/lib/match-db/live'
import { nameToSlug } from '@/lib/playerIndex'
import { match } from '../fixtures/matchDbFixtures'

function data(days: Array<[string, string]>, currentDate: string, matches: ReturnType<typeof match>[]): MatchesData {
  return {
    days: days.map(([date, dateIso]) => ({ date, dateIso, label: date })),
    currentDate,
    groups: [{ type: 'court', court: 'Court 1', matches }],
  } as never
}

const R16 = match({
  draw: 'MD U15', round: 'R16', winner: null, scheduledTime: '2026-12-04 13:00:00',
  team1: [{ name: 'Ravin CHUCHAISRI', playerId: '86870', country: 'THA' }, { name: 'Shuwichak MEECHAI', playerId: '22961', country: 'THA' }],
  team2: [{ name: 'Do Yeol CHOI', playerId: '19573', country: 'KOR' }, { name: 'LIM Hyun Woo', playerId: '16959', country: 'KOR' }],
})
const PLAYING = { ...match({
  draw: 'MS U15', round: 'QF', winner: null, scheduledTime: '2026-12-04 12:00:00',
  team1: [{ name: 'Soma YOSHIMURA', playerId: '1', country: 'JPN' }], team2: [{ name: 'Hikari KAWAKAMI', playerId: '2', country: 'JPN' }],
  scores: [{ t1: 11, t2: 9 }],
}), nowPlaying: true }
const DONE_TODAY = match({
  draw: 'MS U15', round: 'R16', winner: 2, scheduledTime: '2026-12-04 09:00:00',
  team1: [{ name: 'Do Yeol CHOI', playerId: '19573', country: 'KOR' }], team2: [{ name: 'Hikari KAWAKAMI', playerId: '2', country: 'JPN' }],
  scores: [{ t1: 12, t2: 21 }, { t1: 12, t2: 21 }],
})
const YESTERDAY = match({
  draw: 'MD U15', round: 'R32', winner: 1, scheduledTime: '2026-12-03 10:00:00',
  team1: [{ name: 'Ravin CHUCHAISRI', playerId: '86870' }], team2: [{ name: 'X Y', playerId: '9' }],
  scores: [{ t1: 21, t2: 8 }, { t1: 21, t2: 16 }],
})
const BAT_TODAY = match({
  draw: 'BD U15', round: 'QF', winner: null, scheduledTime: '14:30',
  team1: [{ name: 'รวิณ ชูชัยศรี [2]', playerId: '55' }], team2: [{ name: 'ก ข', playerId: '56' }],
})

const BWF = { id: 'T-BWF', provider: 'bwf' as const, name: 'Woncheon 2026',
  data: data([['2026-12-03', '2026-12-03'], ['2026-12-04', '2026-12-04']], '2026-12-04', [R16, PLAYING, DONE_TODAY, YESTERDAY]) }
const BAT = { id: 'T-BAT', provider: 'bat' as const, name: 'BAT Open', clubs: { '55': 'Club K' },
  data: data([['25691203', '2026-12-03'], ['25691204', '2026-12-04']], '25691204', [BAT_TODAY]) }

describe('buildLiveSchedule', () => {
  const s = buildLiveSchedule([BWF, BAT], '2026-12-04', new Date('2026-12-04T05:00:00Z'))

  test('keeps today and later only, with a status for each', () => {
    expect(s.generatedAt).toBe('2026-12-04T05:00:00.000Z')
    expect(s.matches.map(m => [m.round, m.event_name, m.status])).toEqual([
      ['R16', 'MS U15', 'finished'], ['QF', 'MS U15', 'in_progress'], ['R16', 'MD U15', 'scheduled'], ['QF', 'BD U15', 'scheduled'],
    ])
  })

  test('a scheduled BWF doubles match carries both pairs keyed like the match DB', () => {
    const m = s.matches.find(x => x.status === 'scheduled' && x.provider === 'bwf')!
    expect(m).toMatchObject({
      tournament_id: 'T-BWF', tournament_name: 'Woncheon 2026', date: '2026-12-04', scheduled_time: '13:00', court: 'Court 1',
      event_name: 'MD U15', discipline: 'MD', age_group: 'U15', round: 'R16', winner_side: null, score_text: null,
    })
    expect(m.side1).toEqual([
      { name: 'Ravin CHUCHAISRI', player_key: nameToSlug('Ravin CHUCHAISRI'), seed: null, club: null, country: 'THA' },
      { name: 'Shuwichak MEECHAI', player_key: nameToSlug('Shuwichak MEECHAI'), seed: null, club: null, country: 'THA' },
    ])
    expect(m.side2.map(p => p.name)).toEqual(['Do Yeol CHOI', 'LIM Hyun Woo'])
  })

  test('a BAT match takes its date from the current day, its club from the roster, and its seed from the name', () => {
    const m = s.matches.find(x => x.provider === 'bat')!
    expect(m).toMatchObject({ date: '2026-12-04', scheduled_time: '14:30', discipline: 'MD' })
    expect(m.side1).toEqual([{ name: 'รวิณ ชูชัยศรี', player_key: nameToSlug('รวิณ ชูชัยศรี [2]'), seed: '2', club: 'Club K', country: null }])
  })

  test('live and finished matches carry the score so far', () => {
    expect(s.matches.find(x => x.status === 'in_progress')).toMatchObject({ score_text: '11-9', winner_side: null })
    expect(s.matches.find(x => x.status === 'finished')).toMatchObject({ score_text: '12-21 12-21', winner_side: 2 })
  })
})

describe('filterLiveSchedule', () => {
  const s = buildLiveSchedule([BWF, BAT], '2026-12-04', new Date('2026-12-04T05:00:00Z'))

  test('by player name, case and spacing ignored', () => {
    expect(filterLiveSchedule(s, { player: 'ravin  chuchaisri' }).map(m => m.round)).toEqual(['R16'])
    expect(filterLiveSchedule(s, { player: 'ชูชัยศรี' }).map(m => m.event_name)).toEqual(['BD U15'])
  })

  test('by player key, tournament and status', () => {
    expect(filterLiveSchedule(s, { player: nameToSlug('Do Yeol CHOI') })).toHaveLength(2)
    expect(filterLiveSchedule(s, { player: 'CHOI', status: 'scheduled' }).map(m => m.round)).toEqual(['R16'])
    expect(filterLiveSchedule(s, { tournament: 'woncheon' })).toHaveLength(3)
    expect(filterLiveSchedule(s, { tournament: 't-bat' })).toHaveLength(1)
  })

  test('limit', () => {
    expect(filterLiveSchedule(s, { limit: 2 })).toHaveLength(2)
  })
})

describe('live schedule file', () => {
  test('round-trips, and a missing file reads as null', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-'))
    try {
      const file = path.join(dir, 'live-schedule.json')
      expect(readLiveSchedule(file)).toBeNull()
      const s = buildLiveSchedule([BWF], '2026-12-04', new Date('2026-12-04T05:00:00Z'))
      writeLiveSchedule(file, s)
      expect(readLiveSchedule(file)).toEqual(s)
      expect(fs.readdirSync(dir)).toEqual(['live-schedule.json'])
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })

  test('sits next to the match DB', () => {
    expect(liveSchedulePath('/x/y/batmatch.db')).toBe('/x/y/live-schedule.json')
  })
})
