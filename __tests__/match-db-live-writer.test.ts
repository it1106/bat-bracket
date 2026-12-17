import fs from 'fs'
import os from 'os'
import path from 'path'
import { refreshLiveSchedule } from '@/lib/match-db/live-writer'
import { readLiveSchedule } from '@/lib/match-db/live'
import { getMatchesFull } from '@/lib/matches-full-memcache'
import { cache as bracketCache, rawHtmlCache, refreshBracketForResult } from '@/lib/bracket-cache'
import { getCached as getCachedDraws } from '@/lib/draws-cache'
import { readTournamentsTxt } from '@/lib/tournaments-txt-files'
import { match } from '../fixtures/matchDbFixtures'

jest.mock('../lib/today', () => ({ getTodayIso: () => '2026-12-04' }))
jest.mock('../lib/tournaments-registry', () => ({
  listAllTournaments: () => [{ id: 'T-BWF', provider: 'bwf', done: false, name: 'Woncheon 2026' }],
  resolveRef: (id: string) => ({ id: id.toUpperCase(), provider: id.toUpperCase() === 'T-BWF' ? 'bwf' : 'bat' }),
}))
jest.mock('../lib/discovery-store', () => ({ loadDiscovered: async () => ({ entries: [{ id: 'T-BAT', name: 'BAT Open' }] }) }))
jest.mock('../lib/clubs-cache', () => ({ readClubsCache: async (id: string) => (id === 'T-BAT' ? { '55': 'Club K' } : null) }))
jest.mock('../lib/matches-full-memcache', () => ({ getMatchesFull: jest.fn() }))
jest.mock('../lib/draws-cache', () => ({ getCached: jest.fn(), readDrawsDisk: jest.fn(async () => null) }))
jest.mock('../lib/bracket-cache', () => ({
  cache: new Map(), rawHtmlCache: new Map(),
  makeBracketKey: (g: string, d: string) => `${g.toLowerCase()}:${d}`,
  refreshBracketForResult: jest.fn(),
}))

jest.mock('../lib/tournaments-txt-files', () => ({ readTournamentsTxt: jest.fn(() => '') }))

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

  test('a BWF bracket adds the not-yet-scheduled QF and refreshes a bracket behind the schedule', async () => {
    const p = (id: string, name: string) => `<span class="bk-player" data-player-id="${id}">${name}</span>`
    const row = (players: string, win = false) => `<div class="bk-row${win ? ' winner' : ''}"><div class="bk-team-players">${players || '<span class="bk-player"></span>'}</div></div>`
    const box = (a: string, b: string) => `<div class="bk-match-box">${a}${b}</div>`
    const html = (r16Decided: boolean) => `<div class="bk-round"><div class="bk-round-label">R16</div>`
      + box(row(p('1', 'Ravin CHUCHAISRI') + p('2', 'Shuwichak MEECHAI'), r16Decided), row(p('3', 'Do Yeol CHOI') + p('4', 'LIM Hyun Woo')))
      + box(row(p('5', 'Hikari KAWAKAMI') + p('6', 'Soma YOSHIMURA'), true), row(p('7', 'LEE Joo Won') + p('8', 'PARK Geon Hui')))
      + `</div><div class="bk-round"><div class="bk-round-label">QF</div>`
      + box(row(r16Decided ? p('1', 'Ravin CHUCHAISRI') + p('2', 'Shuwichak MEECHAI') : ''), row(p('5', 'Hikari KAWAKAMI') + p('6', 'Soma YOSHIMURA')))
      + `</div>`
    ;(getCachedDraws as jest.Mock).mockReturnValue({ draws: [{ drawNum: '13', name: 'MD U15', size: '64', type: '' }], ts: 0 })
    const r16 = { ...match({ draw: 'MD U15', round: 'R16', winner: 1, scheduledTime: '2026-12-04 13:00:00',
      team1: [{ name: 'Ravin CHUCHAISRI', playerId: '1' }, { name: 'Shuwichak MEECHAI', playerId: '2' }],
      team2: [{ name: 'Do Yeol CHOI', playerId: '3' }, { name: 'LIM Hyun Woo', playerId: '4' }],
      scores: [{ t1: 21, t2: 15 }, { t1: 23, t2: 25 }, { t1: 21, t2: 12 }] }), drawNum: '13' }
    ;(getMatchesFull as jest.Mock).mockImplementation((id: string) => (id === 'T-BWF' ? day([r16]) : undefined))

    // The bracket has not caught up with the R16 result: it asks for a refresh.
    bracketCache.set('t-bwf:13', { bracket: { html: html(false), format: 'single-elimination' }, ts: 0 })
    await refreshLiveSchedule(['T-BWF'], file)
    expect(refreshBracketForResult).toHaveBeenCalledWith('T-BWF', '13', '1,2,3,4')

    // Once it has: the QF is listed, with no time yet.
    ;(refreshBracketForResult as jest.Mock).mockClear()
    bracketCache.set('t-bwf:13', { bracket: { html: html(true), format: 'single-elimination' }, ts: 1 })
    await refreshLiveSchedule(['T-BWF'], file)
    expect(refreshBracketForResult).not.toHaveBeenCalled()
    const qf = readLiveSchedule(file)!.matches.find(m => m.round === 'QF')!
    expect(qf).toMatchObject({ status: 'not_scheduled', source: 'bracket', event_name: 'MD U15', tournament_name: 'Woncheon 2026' })
    expect([qf.side1, qf.side2].map(s => s.map(x => x.name).join(' / '))).toEqual(['Ravin CHUCHAISRI / Shuwichak MEECHAI', 'Hikari KAWAKAMI / Soma YOSHIMURA'])
    bracketCache.clear(); rawHtmlCache.clear()
  })

  test('a tournament not in the draws cache takes its draws from its schedule', async () => {
    ;(getCachedDraws as jest.Mock).mockReturnValue(undefined)
    const r16 = { ...match({ draw: 'BD U15', round: 'R16', winner: null, scheduledTime: '15:00',
      team1: [{ name: 'ก ข', playerId: '1' }], team2: [{ name: 'ค ง', playerId: '2' }] }), drawNum: '7' }
    ;(getMatchesFull as jest.Mock).mockImplementation((id: string) => (id === 'T-BAT' ? day([r16], '25691204') : undefined))
    const box = (a: string, b: string) => `<div class="bk-match-box"><div class="bk-row">${a}</div><div class="bk-row">${b}</div></div>`
    const p = (id: string, name: string) => `<span class="bk-player" data-player-id="${id}">${name}</span>`
    bracketCache.set('t-bat:7', { bracket: { html: `<div class="bk-round"><div class="bk-round-label">QF</div>${box(p('3', 'จ ฉ'), p('4', 'ช ซ'))}</div>`, format: 'single-elimination' }, ts: 0 })
    await refreshLiveSchedule(['T-BAT'], file)
    const qf = readLiveSchedule(file)!.matches.find(m => m.source === 'bracket')!
    expect(qf).toMatchObject({ event_name: 'BD U15', round: 'QF', status: 'not_scheduled' })
    bracketCache.clear()
  })

  test('a denied tournament stays out of the snapshot', async () => {
    ;(readTournamentsTxt as jest.Mock).mockReturnValueOnce('# deny-name bat open')
    ;(getMatchesFull as jest.Mock).mockImplementation(() => day([match({ draw: 'MS50', round: 'QF', winner: null, scheduledTime: '14:30',
      team1: [{ name: 'ก ข', playerId: '1' }], team2: [{ name: 'ค ง', playerId: '2' }] })], '25691204'))
    await expect(refreshLiveSchedule(['T-BAT'], file)).resolves.toBe(0)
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
