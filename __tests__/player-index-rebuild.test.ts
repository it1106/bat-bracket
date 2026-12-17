jest.mock('../lib/tournaments-registry', () => ({
  listAllTournaments: jest.fn(),
}))
jest.mock('../lib/discovery-store', () => ({
  loadDiscovered: jest.fn(async () => ({ version: 1, entries: [] })),
}))
jest.mock('../lib/day-cache', () => ({ readFullCache: jest.fn(), readDayCache: jest.fn() }))
jest.mock('../lib/today', () => ({ getTodayIso: jest.fn(() => '2026-05-28') }))
jest.mock('../lib/clubs-cache', () => ({
  readClubsCache: jest.fn(),
  writeClubsCache: jest.fn(),
}))
jest.mock('../lib/bracket-cache', () => ({
  playerClubCache: new Map<string, string>(),
  fetchTournamentPlayerClubs: jest.fn(),
}))
jest.mock('../lib/player-index-cache', () => ({
  readIndexCache: jest.fn(),
  writeIndexCache: jest.fn(),
  writeLeaderboardsCache: jest.fn(),
  readIdentityMap: jest.fn(),
  writeIdentityMap: jest.fn(),
  readPlayerLinks: jest.fn().mockResolvedValue([]),
}))
jest.mock('../lib/match-db/sync', () => ({ syncMatchDb: jest.fn() }))
jest.mock('../lib/tournaments-txt-files', () => ({ readTournamentsTxt: jest.fn(() => '') }))

import { listAllTournaments } from '@/lib/tournaments-registry'
import { loadDiscovered } from '@/lib/discovery-store'
import { readFullCache, readDayCache } from '@/lib/day-cache'
import { readClubsCache } from '@/lib/clubs-cache'
import { fetchTournamentPlayerClubs } from '@/lib/bracket-cache'
import { readIndexCache, writeIndexCache, writeLeaderboardsCache, readIdentityMap, writeIdentityMap } from '@/lib/player-index-cache'
import { rebuildAll } from '@/lib/player-index-rebuild'
import { syncMatchDb } from '@/lib/match-db/sync'
import { readTournamentsTxt } from '@/lib/tournaments-txt-files'

describe('rebuildAll', () => {
  beforeEach(() => {
    jest.resetAllMocks()
    ;(loadDiscovered as jest.Mock).mockResolvedValue({ version: 1, entries: [] })
    ;(readTournamentsTxt as jest.Mock).mockReturnValue('')
    ;(readIdentityMap as jest.Mock).mockResolvedValue(null)
    ;(writeIdentityMap as jest.Mock).mockResolvedValue(undefined)
    ;(syncMatchDb as jest.Mock).mockResolvedValue({ status: 'unchanged' })
  })

  it('syncs the match DB with each provider\'s collected inputs', async () => {
    ;(listAllTournaments as jest.Mock).mockReturnValue([{ id: 'ID1', provider: 'bat', done: false }, { id: 'ID2', provider: 'bwf', done: false }])
    ;(readFullCache as jest.Mock).mockResolvedValue({ days: [], groups: [], currentDate: '2026-05-01' })
    ;(readClubsCache as jest.Mock).mockResolvedValue({})
    ;(readIndexCache as jest.Mock).mockResolvedValue(null)
    await rebuildAll()
    expect(syncMatchDb).toHaveBeenCalledTimes(1)
    expect(syncMatchDb).toHaveBeenCalledWith({
      bat: [expect.objectContaining({ tournamentId: 'ID1' })],
      bwf: [expect.objectContaining({ tournamentId: 'ID2' })],
    })
  })

  it('leaves denied tournaments out of the index and the match DB, listed or discovered', async () => {
    ;(readTournamentsTxt as jest.Mock).mockReturnValue('# deny-name อาวุโส\n# deny 08E7FE57-56E4-47F9-B072-54C28CA55D56')
    ;(listAllTournaments as jest.Mock).mockReturnValue([
      { id: 'YOUTH', provider: 'bat', done: false, name: 'Ponsana 2026' },
      { id: 'LISTED', provider: 'bat', done: false, name: 'กีฬาอาวุโสแห่งชาติ ครั้งที่ 8' },
      { id: '08e7fe57-56e4-47f9-b072-54c28ca55d56', provider: 'bat', done: false, name: 'Denied by id' },
      { id: 'ID2', provider: 'bwf', done: false },
    ])
    ;(loadDiscovered as jest.Mock).mockResolvedValue({
      version: 1, entries: [{ id: 'DISC', name: 'คัดภาค 1 กีฬาอาวุโสแห่งชาติครั้งที่ 9', hasBracket: true }],
    })
    ;(readFullCache as jest.Mock).mockResolvedValue({ days: [], groups: [], currentDate: '2026-05-01' })
    ;(readClubsCache as jest.Mock).mockResolvedValue({})
    ;(readIndexCache as jest.Mock).mockResolvedValue(null)
    await rebuildAll()
    const { bat } = (syncMatchDb as jest.Mock).mock.calls[0][0]
    expect(bat.map((t: { tournamentId: string }) => t.tournamentId)).toEqual(['YOUTH'])
  })

  it('does not sync the match DB when a provider has no tournaments (keeps the previous DB, like the index)', async () => {
    ;(listAllTournaments as jest.Mock).mockReturnValue([{ id: 'ID1', provider: 'bat', done: false }])
    ;(readFullCache as jest.Mock).mockImplementation(async (id: string) =>
      id === 'ID1' ? { days: [], groups: [], currentDate: '2026-05-01' } : null)
    ;(readClubsCache as jest.Mock).mockResolvedValue({})
    ;(readIndexCache as jest.Mock).mockResolvedValue(null)
    await rebuildAll()
    expect(syncMatchDb).not.toHaveBeenCalled()
  })

  it('does not sync the match DB when collecting a provider fails', async () => {
    ;(listAllTournaments as jest.Mock).mockReturnValue([])
    ;(loadDiscovered as jest.Mock).mockRejectedValue(new Error('disk'))
    jest.spyOn(console, 'log').mockImplementation(() => {})
    await rebuildAll()
    expect(syncMatchDb).not.toHaveBeenCalled()
  })

  it('skips providers with no registry tournaments', async () => {
    ;(listAllTournaments as jest.Mock).mockReturnValue([])
    const out = await rebuildAll()
    expect(out.rebuilt).toEqual([])
    expect(out.skipped).toContain('bat')
    expect(out.skipped).toContain('bwf')
    expect(out.skipped).toContain('combined')
  })

  it('skips a provider whose tournaments have no pinned full cache', async () => {
    ;(listAllTournaments as jest.Mock).mockReturnValue([{ id: 'ID0', provider: 'bat', done: false }])
    ;(readFullCache as jest.Mock).mockResolvedValue(null)
    const out = await rebuildAll()
    expect(out.skipped).toContain('bat')
    expect(writeIndexCache).not.toHaveBeenCalled()
  })

  it('includes a past tournament with a full cache even without the [done] marker', async () => {
    ;(listAllTournaments as jest.Mock).mockReturnValue([{ id: 'ID1', provider: 'bat', done: false }])
    ;(readFullCache as jest.Mock).mockResolvedValue({ days: [], groups: [], currentDate: '2026-05-01' })
    ;(readClubsCache as jest.Mock).mockResolvedValue({})
    ;(readIndexCache as jest.Mock).mockResolvedValue(null)
    const out = await rebuildAll()
    expect(out.rebuilt).toContain('bat')
    expect(writeIndexCache).toHaveBeenCalled()
    expect(writeLeaderboardsCache).toHaveBeenCalled()
  })

  it('includes a discovered (non-registry) tournament that has a full cache', async () => {
    ;(listAllTournaments as jest.Mock).mockReturnValue([])
    ;(loadDiscovered as jest.Mock).mockResolvedValue({
      version: 1,
      entries: [{ id: 'DISC1', name: 'National Youth Games', hasBracket: true, discoveredAt: '', lastSeenOnUpcomingAt: '' }],
    })
    ;(readFullCache as jest.Mock).mockResolvedValue({ days: [], groups: [], currentDate: '2026-05-01' })
    ;(readClubsCache as jest.Mock).mockResolvedValue({})
    ;(readIndexCache as jest.Mock).mockResolvedValue(null)
    const out = await rebuildAll()
    expect(out.rebuilt).toContain('bat')
    expect(writeIndexCache).toHaveBeenCalled()
  })

  it('fetches clubs when no clubs cache exists', async () => {
    ;(listAllTournaments as jest.Mock).mockReturnValue([{ id: 'ID2', provider: 'bat', done: false }])
    ;(readFullCache as jest.Mock).mockResolvedValue({ days: [], groups: [], currentDate: '2026-05-01' })
    ;(readClubsCache as jest.Mock).mockResolvedValue(null)
    ;(fetchTournamentPlayerClubs as jest.Mock).mockResolvedValue(true)
    ;(readIndexCache as jest.Mock).mockResolvedValue(null)
    await rebuildAll()
    expect(fetchTournamentPlayerClubs).toHaveBeenCalledWith('id2')
  })

  it('builds combined index when both bat and bwf rebuild', async () => {
    ;(listAllTournaments as jest.Mock).mockReturnValue([
      { id: 'ID_BAT', provider: 'bat', done: false },
      { id: 'ID_BWF', provider: 'bwf', done: false },
    ])
    ;(readFullCache as jest.Mock).mockResolvedValue({ days: [], groups: [], currentDate: '2026-05-01' })
    ;(readClubsCache as jest.Mock).mockResolvedValue({})
    ;(readIndexCache as jest.Mock).mockResolvedValue(null)
    const out = await rebuildAll()
    expect(out.rebuilt).toContain('combined')
    expect(writeIdentityMap).toHaveBeenCalled()
    expect(writeLeaderboardsCache).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'combined' })
    )
  })

  describe('active tournaments via activeData', () => {
    const liveDay = { date: '2569-05-28', label: 'Day 1', dateIso: '2026-05-28' }
    const resolved = {
      draw: 'MS', drawNum: '1', round: 'QF',
      team1: [{ name: 'Alice', playerId: 'a' }],
      team2: [{ name: 'Bob', playerId: 'b' }],
      winner: 1, scores: [{ t1: 21, t2: 10 }],
      court: '1', walkover: false, retired: false, nowPlaying: false,
    }
    const unplayed = { ...resolved, round: 'SF', winner: null, scores: [], team1: [{ name: 'Carol', playerId: 'c' }], team2: [{ name: 'Dave', playerId: 'd' }] }

    function liveData(matches: unknown[]) {
      return new Map([['LIVE', {
        days: [liveDay], currentDate: '2569-05-28',
        groups: [{ type: 'time', time: '09:00', matches }],
      }]])
    }

    it('builds an active tournament supplied only via activeData', async () => {
      ;(listAllTournaments as jest.Mock).mockReturnValue([{ id: 'LIVE', provider: 'bat', done: false }])
      ;(readFullCache as jest.Mock).mockResolvedValue(null) // not pinned
      ;(readClubsCache as jest.Mock).mockResolvedValue({})
      const out = await rebuildAll({ activeData: liveData([resolved]) as never })
      expect(out.rebuilt).toContain('bat')
      expect(writeIndexCache).toHaveBeenCalled()
    })

    it('skips an active tournament with no resolved matches', async () => {
      ;(listAllTournaments as jest.Mock).mockReturnValue([{ id: 'LIVE', provider: 'bat', done: false }])
      ;(readFullCache as jest.Mock).mockResolvedValue(null)
      ;(readClubsCache as jest.Mock).mockResolvedValue({})
      const out = await rebuildAll({ activeData: liveData([unplayed]) as never })
      expect(out.skipped).toContain('bat')
      expect(writeIndexCache).not.toHaveBeenCalled()
    })

    // BWF's getMatchesFull bundles *every* day into `groups` (unlike BAT, whose
    // `groups` is just the current day). The current-day reuse branch must NOT
    // fire for BWF, or the all-days `groups` would be merged on top of the
    // per-day fetches and double-count matches.
    it('does not double-count an active BWF tournament (all-days groups + per-day fetches)', async () => {
      const matchA = { ...resolved, round: 'QF', team1: [{ name: 'Ann', playerId: 'ann' }], team2: [{ name: 'Bea', playerId: 'bea' }] }
      const matchB = { ...resolved, round: 'SF', team1: [{ name: 'Cy', playerId: 'cy' }], team2: [{ name: 'Dot', playerId: 'dot' }] }
      ;(listAllTournaments as jest.Mock).mockReturnValue([{ id: 'LIVEBWF', provider: 'bwf', done: false }])
      ;(readFullCache as jest.Mock).mockResolvedValue(null)
      ;(readDayCache as jest.Mock).mockResolvedValue(null) // nothing pinned → use ensureDay
      // BWF activeData: both days unioned into a single `groups`, currentDate is
      // the live (today) ISO day.
      const bwfActive = new Map([['LIVEBWF', {
        days: [
          { date: '2026-05-27', label: '27', dateIso: '2026-05-27' },
          { date: '2026-05-28', label: '28', dateIso: '2026-05-28' },
        ],
        currentDate: '2026-05-28',
        groups: [{ type: 'time', time: '09:00', matches: [matchA, matchB] }],
      }]])
      // ensureDay returns each day's own matches (proper per-day attribution).
      const ensureDay = jest.fn(async (_id: string, date: string) =>
        date === '2026-05-27'
          ? [{ type: 'time', time: '09:00', matches: [matchA] }]
          : [{ type: 'time', time: '10:00', matches: [matchB] }],
      )
      await rebuildAll({ ensureDay: ensureDay as never, activeData: bwfActive as never })
      const bwfWrite = (writeIndexCache as jest.Mock).mock.calls
        .map((c) => c[0])
        .find((idx) => idx.provider === 'bwf')
      expect(bwfWrite).toBeDefined()
      expect(bwfWrite.totalMatches).toBe(2) // matchA + matchB, each once — not 3
    })
  })
})
