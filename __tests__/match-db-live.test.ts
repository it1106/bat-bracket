import fs from 'fs'
import os from 'os'
import path from 'path'
import type { BracketRound, MatchesData, MatchPlayer } from '@/lib/types'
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

  test('a nickname matches every name its aliases give', () => {
    const nicknames = { ren: 'รวิณ', 'ren-en': 'Ravin CHUCHAISRI' }
    expect(filterLiveSchedule(s, { player: 'Ren' }, nicknames).map(m => m.event_name)).toEqual(['MD U15', 'BD U15'])
    expect(filterLiveSchedule(s, { player: 'Ren' })).toEqual([])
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

describe('buildLiveSchedule with brackets', () => {
  const p = (playerId: string, name: string): MatchPlayer => ({ playerId, name })
  const slot = (a: MatchPlayer[], b: MatchPlayer[], winner: 1 | 2 | null = null, extra: object = {}) =>
    ({ teams: [a, b] as [MatchPlayer[], MatchPlayer[]], seeds: [undefined, undefined] as [undefined, undefined], winner, scores: [], walkover: false, retired: false, ...extra })
  const RAVIN = [p('1', 'Ravin CHUCHAISRI'), p('2', 'Shuwichak MEECHAI')]
  const KOR = [p('3', 'Do Yeol CHOI'), p('4', 'LIM Hyun Woo')]
  const JPN = [p('5', 'Hikari KAWAKAMI'), p('6', 'Soma YOSHIMURA')]
  const KOR2 = [p('7', 'LEE Joo Won'), p('8', 'PARK Geon Hui')]
  const MAS = [p('9', 'Yeo JULIUS'), p('10', 'Suhaime SHAHADZRYL')]
  const KOR3 = [p('11', 'AN Da El'), p('12', 'BAE Jun Yeop')]
  // R16: Ravin beat KOR, JPN v KOR2 not played yet, MAS beat ?, KOR3 v nobody known.
  const rounds: BracketRound[] = [
    { name: 'R16', matches: [slot(RAVIN, KOR, 1), slot(JPN, KOR2), slot(MAS, [p('13', 'Q R')], 1), slot(KOR3, [p('14', 'S T')], 1)] },
    { name: 'QF', matches: [slot(RAVIN, []), slot(MAS, KOR3)] },
    { name: 'SF', matches: [slot([], [])] },
  ]
  const t = { id: 'T-BWF', provider: 'bwf' as const, name: 'Woncheon',
    data: data([['2026-12-04', '2026-12-04']], '2026-12-04', []), brackets: [{ drawNum: '13', drawName: 'MD U15', rounds }] }

  test('undecided bracket matches with a known side are listed as not scheduled', () => {
    const s = buildLiveSchedule([t], '2026-12-04')
    expect(s.matches.map(m => [m.round, m.status, m.side1.map(x => x.name).join('/'), m.side2.map(x => x.name).join('/')])).toEqual([
      ['R16', 'not_scheduled', 'Hikari KAWAKAMI/Soma YOSHIMURA', 'LEE Joo Won/PARK Geon Hui'],
      ['QF', 'not_scheduled', 'Ravin CHUCHAISRI/Shuwichak MEECHAI', ''],
      ['QF', 'not_scheduled', 'Yeo JULIUS/Suhaime SHAHADZRYL', 'AN Da El/BAE Jun Yeop'],
    ])
    expect(s.matches[0]).toMatchObject({ provider: 'bwf', event_name: 'MD U15', discipline: 'MD', age_group: 'U15', date: null, scheduled_time: null, court: null, source: 'bracket' })
  })

  test('an open slot says which match its player comes from', () => {
    const qf = buildLiveSchedule([t], '2026-12-04').matches.find(m => m.round === 'QF' && m.side2.length === 0)!
    expect(qf.side2_from).toEqual({
      side1: JPN.map(x => expect.objectContaining({ name: x.name })),
      side2: KOR2.map(x => expect.objectContaining({ name: x.name })),
    })
    expect(qf.side1_from).toBeUndefined()
  })

  test('a match already in the order of play is not listed twice', () => {
    const scheduled = match({ draw: 'MD U15', round: 'QF', winner: null, scheduledTime: '2026-12-05 10:00:00',
      team1: MAS, team2: KOR3 })
    const withSchedule = { ...t, data: data([['2026-12-05', '2026-12-05']], '2026-12-05', [scheduled]) }
    const s = buildLiveSchedule([withSchedule], '2026-12-04')
    const qfs = s.matches.filter(m => m.side1.some(x => x.name === 'Yeo JULIUS'))
    expect(qfs.map(m => [m.status, m.source, m.scheduled_time])).toEqual([['scheduled', 'schedule', '10:00']])
  })

  test('a BAT bracket footer time and date makes the match scheduled', () => {
    const bat = { ...t, provider: 'bat' as const, brackets: [{ drawNum: '1', drawName: 'BD U15', rounds: [
      { name: 'Quarter final', matches: [slot(RAVIN, JPN, null, { date: '5/12/2569', time: '09:30', court: 'Court 3' })] },
    ] }] }
    expect(buildLiveSchedule([bat], '2026-12-04').matches[0]).toMatchObject({
      round: 'QF', status: 'scheduled', date: '2026-12-05', scheduled_time: '09:30', court: 'Court 3', source: 'bracket',
    })
  })

  test('player filter finds a player waiting in a slot\'s feeder match', () => {
    const s = buildLiveSchedule([t], '2026-12-04')
    expect(filterLiveSchedule(s, { player: 'KAWAKAMI' }).map(m => m.round)).toEqual(['R16', 'QF'])
    expect(filterLiveSchedule(s, { status: 'not_scheduled' })).toHaveLength(3)
  })
})

test('a day grouped by start time gives each match its group time', () => {
  const m = { ...match({
    draw: 'BS U13', round: 'R64', winner: null,
    team1: [{ name: 'ภาคิน สุริยะมงคล', playerId: '7' }], team2: [{ name: 'ก ข', playerId: '8' }],
  }), court: 'Winning Seven Soccer Club สาย 1' }
  const t = { id: 'T-TIME', provider: 'bat' as const, name: 'Rising Star',
    data: { days: [{ date: '25691211', dateIso: '2026-12-11', label: '' }], currentDate: '25691211',
      groups: [{ type: 'time', time: '15:40', matches: [m] }] } as never }
  const [row] = buildLiveSchedule([t], '2026-12-11', new Date('2026-12-11T05:00:00Z')).matches
  expect(row).toMatchObject({ date: '2026-12-11', scheduled_time: '15:40', court: 'Winning Seven Soccer Club สาย 1' })
})

test('country keeps matches with a player from that country, case-insensitive', () => {
  const s = buildLiveSchedule([BWF, BAT], '2026-12-04', new Date('2026-12-04T05:00:00Z'))
  const tha = filterLiveSchedule(s, { country: 'tha' })
  expect(tha.length).toBeGreaterThan(0)
  expect(tha.every(m => [...m.side1, ...m.side2].some(p => p.country === 'THA'))).toBe(true)
  expect(new Set(filterLiveSchedule(s, { country: 'JPN' }).map(m => m.event_name))).toEqual(new Set(['MS U15']))
  expect(filterLiveSchedule(s, { country: 'THA', tournament: 'BAT Open' })).toEqual([])
})
