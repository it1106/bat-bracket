import fs from 'fs'
import os from 'os'
import path from 'path'
import { refreshLiveSchedule } from '@/lib/match-db/live-writer'
import { readLiveSchedule } from '@/lib/match-db/live'
import { getMatchesFull } from '@/lib/matches-full-memcache'
import { match } from '../fixtures/matchDbFixtures'

jest.mock('../lib/today', () => ({ getTodayIso: () => '2026-12-04' }))
jest.mock('../lib/tournaments-registry', () => ({
  listAllTournaments: () => [{ id: 'T-BWF', provider: 'bwf', done: false, name: 'Woncheon 2026' }],
  resolveRef: (id: string) => ({ id: id.toUpperCase(), provider: id.toUpperCase() === 'T-BWF' ? 'bwf' : 'bat' }),
}))
jest.mock('../lib/discovery-store', () => ({ loadDiscovered: async () => ({ entries: [{ id: 'T-BAT', name: 'BAT Open' }] }) }))
jest.mock('../lib/clubs-cache', () => ({ readClubsCache: async (id: string) => (id === 'T-BAT' ? { '55': 'Club K' } : null) }))
jest.mock('../lib/matches-full-memcache', () => ({ getMatchesFull: jest.fn() }))

const day = (matches: ReturnType<typeof match>[], date = '2026-12-04') =>
  ({ data: { days: [{ date, dateIso: '2026-12-04', label: '' }], currentDate: date, groups: [{ type: 'court', court: 'C', matches }] }, ts: 0 })

describe('refreshLiveSchedule', () => {
  let dir: string, file: string
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-writer-')); file = path.join(dir, 'live-schedule.json') })
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); jest.restoreAllMocks() })

  test('writes warmed tournaments with names, providers and BAT clubs', async () => {
    ;(getMatchesFull as jest.Mock).mockImplementation((id: string) => ({
      'T-BWF': day([match({ draw: 'MD U15', round: 'R16', winner: null, scheduledTime: '2026-12-04 13:00:00',
        team1: [{ name: 'Ravin CHUCHAISRI', playerId: '1' }], team2: [{ name: 'Do Yeol CHOI', playerId: '2' }] })]),
      'T-BAT': day([match({ draw: 'BD U15', round: 'QF', winner: null, scheduledTime: '14:30',
        team1: [{ name: 'รวิณ ชูชัยศรี', playerId: '55' }], team2: [{ name: 'ก ข', playerId: '56' }] })], '25691204'),
    } as Record<string, unknown>)[id])
    await expect(refreshLiveSchedule(['T-BWF', 'T-BAT', 'T-GONE'], file)).resolves.toBe(2)
    const s = readLiveSchedule(file)!
    expect(s.matches.map(m => [m.provider, m.tournament_name, m.scheduled_time])).toEqual([
      ['bwf', 'Woncheon 2026', '13:00'], ['bat', 'BAT Open', '14:30'],
    ])
    expect(s.matches[1].side1[0].club).toBe('Club K')
  })

  test('nothing live writes an empty snapshot, so finished tournaments drop out', async () => {
    await expect(refreshLiveSchedule([], file)).resolves.toBe(0)
    expect(readLiveSchedule(file)!.matches).toEqual([])
  })

  test('a failure is logged, not thrown', async () => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => {})
    ;(getMatchesFull as jest.Mock).mockImplementation(() => { throw new Error('boom') })
    await expect(refreshLiveSchedule(['T-BWF'], file)).resolves.toBeNull()
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/^\[live-schedule\] write failed err=boom/))
  })
})
