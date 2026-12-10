import fs from 'fs'
import os from 'os'
import path from 'path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { writeMatchDb } from '@/lib/match-db/build'
import { MatchDbReader } from '@/lib/match-db/query'
import { createBatmatchDbServer } from '@/mcp/batmatch-db/server'
import {
  categoryKey, categoryLabel, contributionsFor, deductionSchedule, dropsOn, eligibleIn, getRanking, publishDateIso, setRankingDir, totalOn,
} from '@/mcp/batmatch-db/ranking'
import type { Ranking, RankingPlayerDetail, RankingPlayerTournament } from '@/lib/types'
import { fixtureInputs } from '../fixtures/matchDbFixtures'

type TextResult = { content: Array<{ type: string; text: string }>; isError?: boolean }
const json = (r: unknown) => JSON.parse((r as TextResult).content[0].text)

describe('categoryKey', () => {
  test.each([
    ['BS U15', 'U15|m|s'], ['U15 Boys singles', 'U15|m|s'], ["Boy's singles U15", 'U15|m|s'], ['U15_MS', 'U15|m|s'], ['MS U15', 'U15|m|s'],
    ['GD U13', 'U13|w|d'], ["Girls's doubles U13", 'U13|w|d'], ['XD U17', 'U17|x|d'], ['U17_MXD', 'U17|x|d'], ['Mixed doubles U17', 'U17|x|d'],
    ['MS', 'OPEN|m|s'], ["Men's Singles", 'OPEN|m|s'], ["Women's Doubles", 'OPEN|w|d'], ['Mixed Doubles', 'OPEN|x|d'],
  ])('%s → %s', (raw, key) => expect(categoryKey(raw)).toBe(key))

  test('rejects what is not a category', () => {
    expect(categoryKey('XX U15')).toBeNull()
    expect(categoryKey('U15')).toBeNull()
  })

  test('labels keys the BAT way', () => {
    expect(['U15|m|s', 'U13|w|d', 'U17|x|d', 'OPEN|m|s', 'OPEN|w|d'].map(categoryLabel)).toEqual(['BS U15', 'GD U13', 'XD U17', 'MS', 'WD'])
  })
})

describe('age limits', () => {
  test('junior categories go by year of birth', () => {
    expect(eligibleIn('U15|m|s', 2027, 2012)).toBe(false)
    expect(eligibleIn('U15|m|s', 2027, 2013)).toBe(true)
    expect(eligibleIn('U15|m|s', 2026, 2012)).toBe(true)
    expect(eligibleIn('OPEN|m|s', 2027, 1990)).toBe(true)
  })
})

describe('dates', () => {
  test('publication dates of both providers', () => {
    expect(publishDateIso('8/12/2569', 'bat')).toBe('2026-12-08')
    expect(publishDateIso('08/12/2026', 'bwf')).toBe('2026-12-08')
  })
  test('a result drops at the publication 53 weeks on (a Tuesday)', () => {
    expect(dropsOn('2025-51')).toBe('2026-12-22')
    expect(new Date(dropsOn('2026-5')!).getUTCDay()).toBe(2)
  })
})

const row = (week: string, points: number, extra: Partial<RankingPlayerTournament> = {}): RankingPlayerTournament => ({
  tournamentName: `T ${week}`, tournamentId: `ID-${week}`, sourceEvent: 'BS U15', week, result: '', points,
  countsTowardRankings: ['U15 Boys singles'], countsTowardRankingsParsed: [{ eventName: 'U15 Boys singles', credit: points }], ...extra,
})
const detail = (rows: RankingPlayerTournament[], publishDate = '8/12/2569'): RankingPlayerDetail =>
  ({ globalPlayerId: 'x', publishDate, scrapedAt: '2026-12-09T00:00:00Z', tournaments: rows })

describe('contributions and deductions', () => {
  // 11 results: the weakest (2026-30, 100) sits outside the top 10.
  const weeks = ['2025-51', '2026-5', '2026-10', '2026-15', '2026-20', '2026-25', '2026-35', '2026-40', '2026-45', '2026-48']
  const rows = [...weeks.map((w, i) => row(w, 1000 + i * 100)), row('2026-30', 100)]

  test('only rows credited to the category, one per tournament, best credit', () => {
    const d = detail([
      ...rows,
      row('2026-48', 5000, { sourceEvent: 'BS U17', countsTowardRankingsParsed: [{ eventName: 'U17 Boys singles', credit: 5000 }] }),
      row('2026-48', 1, { tournamentId: 'ID-2026-48' }),
    ])
    const cs = contributionsFor(d, 'U15|m|s')
    expect(cs).toHaveLength(11)
    expect(cs.find((c) => c.week === '2026-48')!.credit).toBe(1900)
  })

  test('the top 10 counts, and a drop lets the 11th result in', () => {
    const cs = contributionsFor(detail(rows), 'U15|m|s')
    expect(totalOn(cs, '2026-12-08')).toBe(14500)
    const sched = deductionSchedule(cs, '2026-12-08', '2027-03-31')
    expect(sched.map((d) => [d.date, d.pointsBefore, d.pointsAfter, d.change])).toEqual([
      ['2026-12-22', 14500, 13600, -900],   // 1000 drops, the 100 comes in
      ['2027-02-02', 13600, 12500, -1100],
      ['2027-03-09', 12500, 11300, -1200],
    ])
    expect(sched[0].dropping).toEqual([{ tournament: 'T 2025-51', playedIn: 'BS U15', credit: 1000 }])
    expect(sched[0].replacedBy).toEqual([{ tournament: 'T 2026-30', playedIn: 'BS U15', credit: 100 }])
  })

  test('an unmarked result played in the category is a reserve that moves in when a counted one drops', () => {
    // The provider marks only the best 10; the 11th is listed as counting toward nothing.
    const d = detail([...rows.slice(0, 10), row('2026-30', 100, { countsTowardRankings: [], countsTowardRankingsParsed: [] })])
    const cs = contributionsFor(d, 'U15|m|s')
    expect(cs.find((c) => c.week === '2026-30')).toMatchObject({ credit: 100, listedAsCounting: false })
    expect(deductionSchedule(cs, '2026-12-08', '2026-12-31')[0]).toMatchObject({ change: -900, replacedBy: [expect.objectContaining({ credit: 100 })] })
    // …but not toward another category.
    expect(contributionsFor(d, 'U17|m|s')).toEqual([])
  })

  test('doubles keep to the pairing', () => {
    const d = detail([
      row('2026-40', 4000, { sourceEvent: 'BD U15', doublesPartner: 'คู่ เอ [2]', countsTowardRankingsParsed: [{ eventName: 'U15 Boys doubles', credit: 4000 }] }),
      row('2026-41', 3000, { sourceEvent: 'BD U15', doublesPartner: 'คู่ บี', countsTowardRankingsParsed: [{ eventName: 'U15 Boys doubles', credit: 3000 }] }),
    ])
    expect(contributionsFor(d, 'U15|m|d', 'คู่ เอ').map((c) => c.credit)).toEqual([4000])
  })
})

// ── Through the MCP server, on cached files ────────────────────────────────

const REN = 'รวิณ ชูชัยศรี'
const slug = (n: string) => encodeURIComponent(n.replace(/ /g, '_'))
const entry = (rank: number, name: string, points: number, id: string, players?: Array<{ name: string; id: string }>) => ({
  rank, name, slug: slug(name), club: 'Club', points, tournaments: 10, globalPlayerId: id,
  ...(players ? { players: players.map((p) => ({ name: p.name, slug: slug(p.name), globalPlayerId: p.id })) } : {}),
})

function writeCaches(dir: string) {
  const bat: Ranking = {
    provider: 'bat', scrapedAt: '2026-12-08T12:00:00Z', publishDate: '8/12/2569', rankingId: '2',
    series: [{ seriesId: '189', label: 'Junior', rankingId: '2', publishDate: '8/12/2569' }],
    events: [
      { eventCode: 'U15_MS', eventName: 'U15 Boys singles', seriesId: '189', rankingId: '2', entries: [
        entry(1, 'ผู้เล่น หนึ่ง', 14000, '1'),      // loses nothing
        entry(2, REN, 14500, '2'),                // loses 3200 by March
        entry(3, 'ผู้เล่น สาม', 13000, '3'),       // no detail: carried
      ] },
      { eventCode: 'U15_MD', eventName: 'U15 Boys doubles', seriesId: '189', rankingId: '2', entries: [
        entry(1, REN, 4000, '2', [{ name: REN, id: '2' }, { name: 'คู่ เอ', id: '9' }]),
      ] },
    ],
  }
  fs.mkdirSync(path.join(dir, 'players', 'ranking-detail', 'bat'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'players', 'ranking-bat.json'), JSON.stringify(bat))
  const weeks = ['2025-51', '2026-5', '2026-10', '2026-15', '2026-20', '2026-25', '2026-35', '2026-40', '2026-45', '2026-48']
  const ren = detail([
    ...weeks.map((w, i) => row(w, 1000 + i * 100)), row('2026-30', 100),
    row('2026-40', 4000, { sourceEvent: 'BD U15', doublesPartner: 'คู่ เอ', countsTowardRankingsParsed: [{ eventName: 'U15 Boys doubles', credit: 4000 }] }),
  ])
  const one = detail(Array.from({ length: 10 }, (_, i) => row(`2026-${39 + i}`, 1400)))   // nothing drops before Sep 2027
  for (const [id, d] of [['2', ren], ['1', one]] as const) {
    fs.writeFileSync(path.join(dir, 'players', 'ranking-detail', 'bat', `${id}.json`), JSON.stringify({ version: 3, detail: { ...d, globalPlayerId: id } }))
  }
  fs.writeFileSync(path.join(dir, 'search-aliases.json'), JSON.stringify({ version: 1, aliases: { ren: REN } }))
}

describe('get_ranking tool', () => {
  let dir: string, reader: MatchDbReader, client: Client
  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ranking-mcp-'))
    writeCaches(dir)
    const file = path.join(dir, 'batmatch.db')
    const { bat, bwf } = fixtureInputs()
    writeMatchDb(file, { byProvider: { bat: [bat], bwf: [bwf] }, levels: {}, links: [], sourceVersion: 'sv' })
    reader = new MatchDbReader(file)
    const [clientT, serverT] = InMemoryTransport.createLinkedPair()
    await createBatmatchDbServer(reader, {
      liveFile: '/nonexistent/live.json', aliasFile: path.join(dir, 'search-aliases.json'),
      rankingDir: path.join(dir, 'players'), appUrl: null,
    }).connect(serverT)
    client = new Client({ name: 'test', version: '0' })
    await client.connect(clientT)
  })
  afterAll(async () => { await client.close(); reader.close(); fs.rmSync(dir, { recursive: true, force: true }) })

  const call = async (args: Record<string, unknown>) => client.callTool({ name: 'get_ranking', arguments: args }) as Promise<TextResult>

  test('a board, by BAT label', async () => {
    const r = json(await call({ category: 'BS U15', limit: 2 }))
    expect(r.boards[0]).toMatchObject({ provider: 'bat', category: 'BS U15', publishDate: '2026-12-08', entriesTotal: 3 })
    expect(r.boards[0].entries.map((e: { rank: number }) => e.rank)).toEqual([1, 2])
  })

  test('a player by nickname: rank, results, deductions and projection', async () => {
    const r = json(await call({ player: 'ren', category: 'BS U15', as_of: '2027-03-31' }))
    const bs = r.rankings[0]
    expect(bs).toMatchObject({ category: 'BS U15', rank: 2, points: 14500, detailSource: 'cache' })
    expect(bs.unlistedPoints).toBeUndefined()
    expect(bs.results).toHaveLength(11)
    expect(bs.results.filter((x: { counted: boolean }) => !x.counted)).toEqual([expect.objectContaining({ week: '2026-30', credit: 100 })])
    expect(bs.deductions.map((d: { change: number }) => d.change)).toEqual([-900, -1100, -1200])
    expect(bs.projection).toMatchObject({ asOf: '2027-03-31', points: 11300, change: -3200, rank: 3, rankNow: 2, competitorsWithDetail: 2, competitorsTotal: 3 })
    expect(bs.projection.around.map((a: { players: string[]; projectedPoints: number }) => [a.players[0], a.projectedPoints])).toEqual([
      ['ผู้เล่น หนึ่ง', 14000], ['ผู้เล่น สาม', 13000], [REN, 11300],
    ])
    expect(bs.projection.around[1].projectionKnown).toBe(false)
  })

  test('doubles carry the partner and only that pairing', async () => {
    const r = json(await call({ player: REN, category: 'BD U15' }))
    expect(r.rankings[0]).toMatchObject({ category: 'BD U15', partner: 'คู่ เอ', points: 4000 })
    expect(r.rankings[0].results).toHaveLength(1)
  })

  test('a board projection reorders by projected points', async () => {
    const r = json(await call({ category: 'BS U15', as_of: '2027-03-31' }))
    expect(r.boards[0].entries.map((e: { projectedRank: number; rank: number }) => [e.projectedRank, e.rank])).toEqual([[1, 1], [2, 3], [3, 2]])
    // REN: 10 on the board, 3 listed results leave the window by 31 Mar.
    expect(r.boards[0].entries.map((e: { projectedTournaments: number }) => e.projectedTournaments)).toEqual([10, 10, 7])
  })

  test('bad input is a tool error', async () => {
    for (const args of [{ category: 'XX U15' }, { player: 'nobody' }, { player: 'ren', as_of: '31/03/2027' }, {}]) {
      expect((await call(args)).isError).toBe(true)
    }
  })

  test('two players with the same name part are not merged', async () => {
    const r = json(await call({ player: 'ผู้เล่น' }))
    expect(r.ambiguous).toBe(true)
    expect(r.candidates).toHaveLength(2)
  })
})

describe('age-out in projections', () => {
  let dir: string
  const born: Record<string, number> = { [slug('ผู้เล่น หนึ่ง')]: 2012, [slug(REN)]: 2013, [slug('คู่ เอ')]: 2012 }
  const birthYear = (_p: 'bat' | 'bwf', s: string) => born[s] ?? null
  beforeAll(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ranking-age-')); writeCaches(dir); setRankingDir(path.join(dir, 'players')) })
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

  test('a board in the next year drops players past the age limit', async () => {
    const r = await getRanking({ category: 'BS U15', asOf: '2027-01-05', appUrl: null, birthYear }) as any
    const b = r.boards[0]
    expect(b.entries.map((e: any) => [e.projectedRank, e.players[0], e.born ?? null, e.birthYearUnknown ?? false])).toEqual([
      [1, REN, 2013, false], [2, 'ผู้เล่น สาม', null, true],   // 14500 − 900 on 22 Dec = 13600 > 13000
    ])
    expect(b.agedOut).toEqual([expect.objectContaining({ rank: 1, players: ['ผู้เล่น หนึ่ง'], born: 2012 })])
    expect(b.agedOutCount).toBe(1)
  })

  test('the same year keeps everyone', async () => {
    const r = await getRanking({ category: 'BS U15', asOf: '2026-12-29', appUrl: null, birthYear }) as any
    expect(r.boards[0].agedOutCount).toBe(0)
  })

  test('a player who ages out is told so; one who stays counts those gone ahead', async () => {
    const one = await getRanking({ player: 'ผู้เล่น หนึ่ง', category: 'BS U15', asOf: '2027-01-05', appUrl: null, birthYear }) as any
    expect(one.rankings[0].projection).toMatchObject({ eligible: false, born: 2012 })
    const ren = await getRanking({ player: REN, category: 'BS U15', asOf: '2027-01-05', appUrl: null, birthYear }) as any
    expect(ren.rankings[0].projection).toMatchObject({ rank: 1, rankNow: 2, agedOutAhead: 1, points: 13600 })
  })

  test('a doubles pairing ages out when either player does', async () => {
    const r = await getRanking({ category: 'BD U15', asOf: '2027-01-05', appUrl: null, birthYear }) as any
    expect(r.boards[0].entries).toEqual([])
    expect(r.boards[0].agedOut[0].born).toEqual([2013, 2012])
  })
})
