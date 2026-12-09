/**
 * @jest-environment jsdom
 */
import { normalizeCourtName, matchLiveCourt, type CourtLive, type LiveJoinDiag } from '@/lib/live-score'
import type { MatchEntry } from '@/lib/types'

function entry(over: Partial<MatchEntry> = {}): MatchEntry {
  return {
    draw: 'WS', drawNum: '1', round: 'QF',
    team1: [{ name: 'A', playerId: '100' }],
    team2: [{ name: 'B', playerId: '200' }],
    winner: null, scores: [],
    court: 'Court - 3', walkover: false, retired: false,
    nowPlaying: true,
    ...over,
  }
}

function live(over: Partial<CourtLive> = {}): CourtLive {
  return {
    courtKey: '3',
    courtName: 'Court 3',
    matchId: 42,
    event: 'WS',
    playerIds: ['100', '200'],
    setScores: [],
    current: null,
    serving: 0,
    winner: 0,
    team1Points: 0, team2Points: 0,
    durationSec: 0,
    ...over,
  }
}

describe('normalizeCourtName', () => {
  it.each([
    ['Court - 3', '3'],
    ['Court 3', '3'],
    ['court3', '3'],
    ['3', '3'],
    ['  Court—3  ', '3'],
    ['Court 12', '12'],
    ['Court A', 'a'],
    ['A', 'a'],
    ['', ''],
  ])('%s → %s', (input, expected) => {
    expect(normalizeCourtName(input)).toBe(expected)
  })
})

describe('matchLiveCourt', () => {
  it('returns live when court key + ≥1 player ID match', () => {
    const map = new Map([['3', live()]])
    expect(matchLiveCourt(entry(), map)).toEqual(live())
  })

  it('returns null when court matches but no player IDs overlap', () => {
    const map = new Map([['3', live({ playerIds: ['999'] })]])
    expect(matchLiveCourt(entry(), map)).toBeNull()
  })

  it('falls back to player-ID scan when court key does not match', () => {
    const map = new Map([['4', live()]])
    expect(matchLiveCourt(entry(), map)).toEqual(live())
  })

  it('returns null when court key does not match AND no player IDs overlap', () => {
    const unrelated = live({ courtKey: '4', playerIds: ['555'] })
    const map = new Map([['4', unrelated]])
    expect(matchLiveCourt(entry(), map)).toBeNull()
  })

  it('still matches when scraped nowPlaying is stale/false (SignalR-driven rescue)', () => {
    const map = new Map([['3', live()]])
    expect(matchLiveCourt(entry({ nowPlaying: false }), map)).toEqual(live())
  })

  it('rejects a player-ID overlap across different events (singles vs doubles same player)', () => {
    // Scheduled: completed WS match of player 100 vs 200
    // Live: player 100 is currently in a XD match with new partners
    const map = new Map([
      ['3', live({ event: 'XD', playerIds: ['100', '300', '400', '500'] })],
    ])
    expect(matchLiveCourt(entry({ draw: 'WS', nowPlaying: false }), map)).toBeNull()
  })

  it('rejects a completed earlier-round match against the same player\'s live later round', () => {
    // Player 100 won their R32 in the morning and is now playing R16 live on court 3.
    // Without the winner guard, the completed R32 record would falsely pair with
    // the live R16 record (same draw, overlapping player ID) and surface twice.
    const map = new Map([['3', live()]])
    const completed = entry({ round: 'R32', winner: 1, scores: [{ t1: 21, t2: 15 }, { t1: 21, t2: 18 }] })
    expect(matchLiveCourt(completed, map)).toBeNull()
  })

  it('tolerates missing event on either side and falls back to player overlap', () => {
    const map = new Map([['3', live({ event: '' })]])
    expect(matchLiveCourt(entry({ draw: 'WS' }), map)).toEqual(live({ event: '' }))
    const map2 = new Map([['3', live()]])
    expect(matchLiveCourt(entry({ draw: '' }), map2)).toEqual(live())
  })

  it('falls back to player-ID scan even when entry court is "Now playing"', () => {
    const map = new Map([['3', live()]])
    expect(matchLiveCourt(entry({ court: 'Now playing' }), map)).toEqual(live())
  })

  it('matches when only one player in common (doubles substitution)', () => {
    const map = new Map([['3', live({ playerIds: ['100', '888'] })]])
    const e = entry({
      team1: [{ name: 'A', playerId: '100' }, { name: 'C', playerId: '777' }],
      team2: [{ name: 'B', playerId: '200' }, { name: 'D', playerId: '999' }],
    })
    expect(matchLiveCourt(e, map)).toBeTruthy()
  })

  it('ignores empty playerId strings on match entry', () => {
    const map = new Map([['3', live({ playerIds: ['', '200'] })]])
    const e = entry({
      team1: [{ name: 'A', playerId: '' }],
      team2: [{ name: 'B', playerId: '200' }],
    })
    expect(matchLiveCourt(e, map)).toBeTruthy()
  })
})

import { normalizePayload } from '@/lib/live-score'

describe('normalizePayload', () => {
  const activeCourt = {
    CID: 1, N: 'Court 3', MID: 42,
    E: 'WS', R: 'QF',
    W: 0, D: 1800,
    T1: { ID: 10, N: 'Team A', F: 'THA', P: 1,
      P1ID: 100, P1N: 'Ratchanok', P1F: 'THA', P1ABR: 'INT',
      P2ID: 0,   P2N: '',          P2F: '',    P2ABR: '',
      P3ID: 0,   P3N: '',          P3F: '',    P3ABR: '' },
    T2: { ID: 20, N: 'Team B', F: 'THA', P: 0,
      P1ID: 200, P1N: 'Pornpawee', P1F: 'THA', P1ABR: 'CHO',
      P2ID: 0,   P2N: '',          P2F: '',    P2ABR: '',
      P3ID: 0,   P3N: '',          P3F: '',    P3ABR: '' },
    SCS: [{ W: 1, T1: 21, T2: 15 }],
    LSC: { GMNO: 2, STNO: 1, T1: 11, T2: 9 },
    SW: false, SW1: false, SW2: false, MST: true,
  }

  it('normalizes an active match with completed sets and a live game', () => {
    const [c] = normalizePayload({ S: 1, CS: [activeCourt] })
    expect(c).toMatchObject({
      courtKey: '3',
      courtName: 'Court 3',
      matchId: 42,
      event: 'WS',
      playerIds: ['100', '200'],
      setScores: [{ t1: 21, t2: 15, winner: 1 }],
      current: { gameNo: 2, setNo: 1, t1: 11, t2: 9 },
      winner: 0,
      team1Points: 1,
      team2Points: 0,
      durationSec: 1800,
    })
  })

  it('defaults event to empty string when payload omits E', () => {
    const { E: _E, ...rest } = activeCourt
    void _E
    const [c] = normalizePayload({ S: 1, CS: [rest] })
    expect(c.event).toBe('')
  })

  it('filters out courts where MID <= 0', () => {
    const idle = { ...activeCourt, MID: 0 }
    expect(normalizePayload({ S: 1, CS: [idle] })).toEqual([])
  })

  it('returns current=null between games (LSC null)', () => {
    const between = { ...activeCourt, LSC: null }
    const [c] = normalizePayload({ S: 1, CS: [between] })
    expect(c.current).toBeNull()
    expect(c.setScores.length).toBe(1)
  })

  it('includes P3ID for triples', () => {
    const triple = {
      ...activeCourt,
      T1: { ...activeCourt.T1, P2ID: 101, P3ID: 102 },
    }
    const [c] = normalizePayload({ S: 1, CS: [triple] })
    expect(c.playerIds).toEqual(expect.arrayContaining(['100', '101', '102', '200']))
  })

  it('handles empty CS array', () => {
    expect(normalizePayload({ S: 1, CS: [] })).toEqual([])
  })

  it('handles missing or non-object input safely', () => {
    expect(normalizePayload(null)).toEqual([])
    expect(normalizePayload({})).toEqual([])
    expect(normalizePayload({ S: 1 })).toEqual([])
  })
})

// BWF reads a different id space out of the same feed. Every payload below is
// taken from a live probe of 0G.AI Singapore Junior International Series 2026
// on 2026-12-09, not invented — see
// docs/superpowers/specs/2026-12-09-bwf-live-scores-design.md §1.
describe('normalizePayload with idField', () => {
  // CID 1, "0G.AI 1", BS U13 R32. Singles: the partner slot sends "" / 0 and
  // the unused third slot sends null / 0.
  const bwfSingles = {
    CID: 1, N: '0G.AI 1', MID: 216, E: 'BS U13', R: 'R32', W: 0, D: 15,
    T1: {
      P: 0,
      P1ID: 3823, P1MEMID: '41864', P1N: 'SU, You Ren',
      P2ID: 0, P2MEMID: '', P2N: '',
      P3ID: 0, P3MEMID: null, P3N: null,
    },
    T2: {
      P: 0,
      P1ID: 3565, P1MEMID: '33317', P1N: 'HOTA Pratit',
      P2ID: 0, P2MEMID: '', P2N: '',
      P3ID: 0, P3MEMID: null, P3N: null,
    },
    SCS: [{ W: 2, T1: 9, T2: 21 }, { W: 0, T1: 7, T2: 9 }],
    LSC: null,
  }

  // CID 2, "0G.AI 4", GD U15 R16 — a real doubles court. Both P1 and P2 are
  // populated in BOTH id spaces; P3 stays empty.
  const bwfDoubles = {
    CID: 2, N: '0G.AI 4', MID: 1124, E: 'GD U15', R: 'R16', W: 0, D: 8,
    T1: {
      P: 0,
      P1ID: 3723, P1MEMID: '41563', P1N: 'LIM Sarah Le En',
      P2ID: 3722, P2MEMID: '37023', P2N: 'NG Faith',
      P3ID: 0, P3MEMID: null, P3N: null,
    },
    T2: {
      P: 0,
      P1ID: 3409, P1MEMID: '10292', P1N: 'AMARA, Alisha Artha',
      P2ID: 3410, P2MEMID: '36381', P2N: 'SUTANTO, Florence Alicia',
      P3ID: 0, P3MEMID: null, P3N: null,
    },
    SCS: [{ W: 2, T1: 4, T2: 21 }, { W: 0, T1: 5, T2: 10 }],
    LSC: null,
  }

  it("idField 'memid' reads BWF member ids, which are what the schedule stores", () => {
    const [c] = normalizePayload({ S: 1, CS: [bwfSingles] }, 'memid')
    expect(c.playerIds).toEqual(['41864', '33317'])
  })

  it("idField 'id' reads TournamentSoftware ids from the same payload", () => {
    const [c] = normalizePayload({ S: 1, CS: [bwfSingles] }, 'id')
    expect(c.playerIds).toEqual(['3823', '3565'])
  })

  it('defaults to the id space, so BAT callers are unaffected', () => {
    const [withArg] = normalizePayload({ S: 1, CS: [bwfSingles] }, 'id')
    const [withoutArg] = normalizePayload({ S: 1, CS: [bwfSingles] })
    expect(withoutArg.playerIds).toEqual(withArg.playerIds)
  })

  it('collects both partners on a doubles court, in either id space', () => {
    const [byMem] = normalizePayload({ S: 1, CS: [bwfDoubles] }, 'memid')
    expect(byMem.playerIds).toEqual(['41563', '37023', '10292', '36381'])

    const [byId] = normalizePayload({ S: 1, CS: [bwfDoubles] }, 'id')
    expect(byId.playerIds).toEqual(['3723', '3722', '3409', '3410'])
  })

  it('never yields more than two ids per side when P3 is empty', () => {
    const [c] = normalizePayload({ S: 1, CS: [bwfDoubles] }, 'memid')
    expect(c.playerIds).toHaveLength(4)
  })

  // The three empty forms the feed actually sends. A String(null) leak would
  // put the literal "null" into playerIds, where two unrelated matches could
  // match each other on it.
  it('drops empty-string, null and zero id slots without coercing them', () => {
    const [byMem] = normalizePayload({ S: 1, CS: [bwfSingles] }, 'memid')
    expect(byMem.playerIds).not.toContain('null')
    expect(byMem.playerIds).not.toContain('')
    expect(byMem.playerIds).not.toContain('0')
    expect(byMem.playerIds).not.toContain('undefined')

    const [byId] = normalizePayload({ S: 1, CS: [bwfSingles] }, 'id')
    expect(byId.playerIds).not.toContain('0')
  })

  it('contributes nothing from a team whose memid slots are all empty', () => {
    const blank = {
      ...bwfSingles,
      T1: { P: 0, P1ID: 3823, P1MEMID: null, P2ID: 0, P2MEMID: '', P3ID: 0, P3MEMID: null },
    }
    const [c] = normalizePayload({ S: 1, CS: [blank] }, 'memid')
    expect(c.playerIds).toEqual(['33317'])
  })

  // MID -1 is the interstitial frame the feed sends while a court is being
  // reassigned to the next match: W back to 0, SCS emptied. Observed on
  // CID 2 at 02:46:30 going 1124 -> -1 -> 214. Dropping it is load-bearing:
  // it is what removes the court from the live map and trips the completion
  // branch in app/page.tsx. See spec §3.
  it('drops the MID -1 court-reassignment frame', () => {
    const reassigning = { ...bwfDoubles, MID: -1, W: 0, SCS: [] }
    expect(normalizePayload({ S: 1, CS: [reassigning] }, 'memid')).toEqual([])
  })

  it('keeps a completed court whose W has gone non-zero, with its sets intact', () => {
    const finished = {
      ...bwfDoubles,
      W: 2,
      SCS: [{ W: 2, T1: 4, T2: 21 }, { W: 2, T1: 6, T2: 21 }],
    }
    const [c] = normalizePayload({ S: 1, CS: [finished] }, 'memid')
    expect(c.matchId).toBe(1124)
    expect(c.winner).toBe(2)
    expect(c.setScores).toEqual([
      { t1: 4, t2: 21, winner: 2 },
      { t1: 6, t2: 21, winner: 2 },
    ])
  })
})

// BWF court names never normalize to the same key as the BWF schedule's, so
// the court fast-path always misses and the player-id fallback carries the
// whole join. Spec §2 documents why that is accepted rather than fixed.
describe('matchLiveCourt BWF join via the fallback path', () => {
  const bwfCourt = {
    CID: 1, N: '0G.AI 1', MID: 216, E: 'BS U13', R: 'R32', W: 0, D: 15,
    T1: { P: 0, P1ID: 3823, P1MEMID: '41864', P2ID: 0, P2MEMID: '', P3ID: 0, P3MEMID: null },
    T2: { P: 0, P1ID: 3565, P1MEMID: '33317', P2ID: 0, P2MEMID: '', P3ID: 0, P3MEMID: null },
    SCS: [{ W: 0, T1: 7, T2: 9 }], LSC: null,
  }

  function bwfMap(over: Record<string, unknown> = {}) {
    const courts = normalizePayload({ S: 1, CS: [{ ...bwfCourt, ...over }] }, 'memid')
    return new Map(courts.map((c) => [c.courtKey, c]))
  }

  function bwfEntry(over: Partial<MatchEntry> = {}): MatchEntry {
    return entry({
      draw: 'BS U13',
      court: 'Court C1',
      team1: [{ name: 'You Ren SU', playerId: '41864' }],
      team2: [{ name: 'Pratit HOTA', playerId: '33317' }],
      ...over,
    })
  }

  it('the two sides normalize to different court keys, so the fast path cannot hit', () => {
    expect(normalizeCourtName('Court C1')).toBe('c1')
    expect(normalizeCourtName('0G.AI 1')).toBe('0gai1')
    expect(normalizeCourtName('Court C1')).not.toBe(normalizeCourtName('0G.AI 1'))
  })

  it('joins anyway, on player-id overlap plus a matching event', () => {
    const hit = matchLiveCourt(bwfEntry(), bwfMap())
    expect(hit).not.toBeNull()
    expect(hit!.matchId).toBe(216)
    // Proof it came through the fallback: the key the entry's court yields is
    // not in the map at all.
    expect(bwfMap().has('c1')).toBe(false)
  })

  it('joins on one overlapping player when the other id is absent', () => {
    const hit = matchLiveCourt(
      bwfEntry({ team1: [{ name: 'You Ren SU', playerId: '41864' }], team2: [{ name: '?', playerId: '' }] }),
      bwfMap(),
    )
    expect(hit!.matchId).toBe(216)
  })

  it('refuses a different event even with full player-id overlap', () => {
    expect(matchLiveCourt(bwfEntry({ draw: 'GS U15' }), bwfMap())).toBeNull()
    expect(matchLiveCourt(bwfEntry(), bwfMap({ E: 'GS U15' }))).toBeNull()
  })

  it('refuses a finished match, whatever the feed says', () => {
    expect(matchLiveCourt(bwfEntry({ winner: 1 }), bwfMap())).toBeNull()
  })

  it('refuses when no player id overlaps', () => {
    const other = bwfEntry({
      team1: [{ name: 'X', playerId: '99991' }],
      team2: [{ name: 'Y', playerId: '99992' }],
    })
    expect(matchLiveCourt(other, bwfMap())).toBeNull()
  })

  // eventMatches returns true when EITHER side is blank, which switches the
  // event guard off and leaves the join resting on player id alone. Pinned
  // here so the risk is visible in tests, not only in spec §2 prose. If this
  // ever becomes a real problem, it is the behaviour to change.
  it('admits a blank feed event, dropping the event guard', () => {
    const hit = matchLiveCourt(bwfEntry(), bwfMap({ E: '' }))
    expect(hit).not.toBeNull()
    expect(hit!.event).toBe('')
  })

  it('admits a blank schedule draw, dropping the event guard', () => {
    const hit = matchLiveCourt(bwfEntry({ draw: '' }), bwfMap())
    expect(hit).not.toBeNull()
    expect(hit!.matchId).toBe(216)
  })
})

describe('matchLiveCourt id-space collision', () => {
  // P*ID values sit in the 3000s and BWF member ids share that range, so
  // reading BOTH spaces would let a BWF player's member id match an unrelated
  // court's P1ID. This is the regression test for that mistake: it should fail
  // if anyone ever unions the two spaces in teamIds().
  const realCourt = {
    CID: 1, N: '0G.AI 1', MID: 216, E: 'BS U13', R: 'R32', W: 0, D: 15,
    T1: { P: 0, P1ID: 3823, P1MEMID: '3999', P2ID: 0, P2MEMID: '', P3ID: 0, P3MEMID: null },
    T2: { P: 0, P1ID: 3565, P1MEMID: '33317', P2ID: 0, P2MEMID: '', P3ID: 0, P3MEMID: null },
    SCS: [], LSC: null,
  }
  // Same event, also unfinished. Its TournamentSoftware P1ID (3999) is
  // numerically equal to the BWF member id of the player we are looking for.
  const decoyCourt = {
    CID: 2, N: '0G.AI 9', MID: 777, E: 'BS U13', R: 'R32', W: 0, D: 5,
    T1: { P: 0, P1ID: 3999, P1MEMID: '58001', P2ID: 0, P2MEMID: '', P3ID: 0, P3MEMID: null },
    T2: { P: 0, P1ID: 4100, P1MEMID: '58002', P2ID: 0, P2MEMID: '', P3ID: 0, P3MEMID: null },
    SCS: [], LSC: null,
  }

  it('joins on the member-id space only, never the P*ID space', () => {
    // The decoy is listed FIRST on purpose. matchLiveCourt's court fast-path
    // misses here ("Court C1" -> "c1" matches neither court key), so it falls
    // back to scanning in insertion order. If teamIds ever unioned the two id
    // spaces, the decoy's P1ID 3999 would match and be returned before the
    // real court is ever reached — which is what makes this test discriminating
    // rather than incidentally green.
    const courts = normalizePayload({ S: 1, CS: [decoyCourt, realCourt] }, 'memid')
    const map = new Map(courts.map((c) => [c.courtKey, c]))
    expect(Array.from(map.values())[0].matchId).toBe(777)

    // The BWF schedule stores member ids, so this player is '3999'.
    const e = entry({
      draw: 'BS U13',
      court: 'Court C1',
      team1: [{ name: 'SU, You Ren', playerId: '3999' }],
      team2: [{ name: 'HOTA Pratit', playerId: '33317' }],
    })

    const hit = matchLiveCourt(e, map)
    expect(hit).not.toBeNull()
    expect(hit!.matchId).toBe(216)
    expect(hit!.matchId).not.toBe(777)
  })
})

import { LiveScoreClient } from '@/lib/live-score'

class MockSocket {
  static last: MockSocket | null = null
  url: string
  readyState = 0
  sent: string[] = []
  onopen: ((ev: Event) => void) | null = null
  onmessage: ((ev: MessageEvent) => void) | null = null
  onclose: ((ev: CloseEvent) => void) | null = null
  onerror: ((ev: Event) => void) | null = null
  constructor(url: string) {
    this.url = url
    MockSocket.last = this
  }
  send(data: string) { this.sent.push(data) }
  close() {
    this.readyState = 3
    this.onclose?.(new CloseEvent('close'))
  }
  simulateOpen() { this.readyState = 1; this.onopen?.(new Event('open')) }
  simulateMessage(payload: unknown) {
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(payload) }))
  }
  simulateClose() { this.readyState = 3; this.onclose?.(new CloseEvent('close')) }
}

function installMocks() {
  ;(global as unknown as { WebSocket: typeof MockSocket }).WebSocket = MockSocket
  const fetchMock = jest.fn()
  global.fetch = fetchMock as unknown as typeof fetch
  return { fetchMock }
}

function mockJsonOk(data: unknown) {
  return { ok: true, status: 200, json: async () => data, text: async () => JSON.stringify(data) } as Response
}

describe('LiveScoreClient — negotiate + connect', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    MockSocket.last = null
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  it('calls negotiate with clientProtocol, connectionData, VClientID', async () => {
    const { fetchMock } = installMocks()
    fetchMock.mockResolvedValue(
      mockJsonOk({ ConnectionToken: 'TOKEN_XYZ', ProtocolVersion: '1.5' }),
    )
    const c = new LiveScoreClient()
    c.connect('GUID-1')
    await Promise.resolve()
    const url = fetchMock.mock.calls[0][0] as string
    expect(url).toContain('/api/livescore/negotiate')
    expect(url).toContain('clientProtocol=1.5')
    expect(url).toContain(encodeURIComponent('[{"name":"scoreboardHub"}]'))
    expect(url).toContain('VClientID=')
  })

  it('opens the WebSocket with the returned connection token after negotiate', async () => {
    const { fetchMock } = installMocks()
    fetchMock.mockResolvedValue(
      mockJsonOk({ ConnectionToken: 'TOK', ProtocolVersion: '1.5' }),
    )
    const c = new LiveScoreClient()
    c.connect('GUID-2')
    await Promise.resolve(); await Promise.resolve()
    expect(MockSocket.last).not.toBeNull()
    expect(MockSocket.last!.url).toContain('wss://livescore.tournamentsoftware.com/signalr/connect')
    expect(MockSocket.last!.url).toContain(`connectionToken=${encodeURIComponent('TOK')}`)
    expect(MockSocket.last!.url).toContain('transport=webSockets')
  })

  it('calls start and sends joinScoreboardNew after socket opens', async () => {
    const { fetchMock } = installMocks()
    fetchMock
      .mockResolvedValueOnce(mockJsonOk({ ConnectionToken: 'TOK', ProtocolVersion: '1.5' })) // negotiate
      .mockResolvedValueOnce(mockJsonOk({ Response: 'started' }))                             // start
    const c = new LiveScoreClient()
    c.connect('GUID-3')
    await Promise.resolve(); await Promise.resolve()
    MockSocket.last!.simulateOpen()
    await Promise.resolve(); await Promise.resolve()
    const startUrl = fetchMock.mock.calls[1][0] as string
    expect(startUrl).toContain('/api/livescore/start')
    expect(MockSocket.last!.sent[0]).toBe(JSON.stringify({
      H: 'scoreboardHub', M: 'joinScoreboardNew', A: ['GUID-3'], I: 0,
    }))
  })

  it('transitions directly to disabled on negotiate 4xx (e.g. rotated VClientID)', async () => {
    const { fetchMock } = installMocks()
    fetchMock.mockResolvedValue({ ok: false, status: 401, json: async () => ({}), text: async () => '' } as Response)
    const c = new LiveScoreClient()
    const states: string[] = []
    c.on('state', (s) => states.push(s))
    c.connect('GUID-4')
    await Promise.resolve(); await Promise.resolve()
    expect(states).toContain('disabled')
    expect(MockSocket.last).toBeNull()
  })
})

describe('LiveScoreClient — messages', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    MockSocket.last = null
  })
  afterEach(() => jest.useRealTimers())

  async function subscribedClient() {
    const { fetchMock } = installMocks()
    fetchMock
      .mockResolvedValueOnce(mockJsonOk({ ConnectionToken: 'TOK', ProtocolVersion: '1.5' }))
      .mockResolvedValue(mockJsonOk({ Response: 'started' }))
    const c = new LiveScoreClient()
    c.connect('GUID-M')
    await Promise.resolve(); await Promise.resolve()
    MockSocket.last!.simulateOpen()
    await Promise.resolve(); await Promise.resolve()
    return c
  }

  it('fires "scoreboard" with normalized courts when sendScoreboard arrives', async () => {
    const c = await subscribedClient()
    const heard: CourtLive[][] = []
    c.on('scoreboard', (cs) => heard.push(cs))
    const payload = {
      S: 1,
      CS: [{
        CID: 1, N: 'Court 1', MID: 7, E: 'WS', R: 'SF', W: 0, D: 120,
        T1: { ID: 1, N: 'T1', F: 'THA', P: 1, P1ID: 11, P1N: 'x', P1F: '', P1ABR: '', P2ID: 0, P2N: '', P2F: '', P2ABR: '', P3ID: 0, P3N: '', P3F: '', P3ABR: '' },
        T2: { ID: 2, N: 'T2', F: 'THA', P: 0, P1ID: 22, P1N: 'y', P1F: '', P1ABR: '', P2ID: 0, P2N: '', P2F: '', P2ABR: '', P3ID: 0, P3N: '', P3F: '', P3ABR: '' },
        SCS: [], LSC: { GMNO: 1, STNO: 1, T1: 5, T2: 3 },
        SW: false, SW1: false, SW2: false, MST: false,
      }],
    }
    MockSocket.last!.simulateMessage({
      C: 'x', M: [{ H: 'scoreboardHub', M: 'sendScoreboard', A: [payload] }],
    })
    expect(heard.length).toBe(1)
    expect(heard[0][0].courtKey).toBe('1')
    expect(heard[0][0].current).toEqual({ gameNo: 1, setNo: 1, t1: 5, t2: 3 })
  })

  it('transitions subscribed → active after first non-empty scoreboard', async () => {
    const c = await subscribedClient()
    const states: string[] = []
    c.on('state', (s) => states.push(s))
    MockSocket.last!.simulateMessage({
      C: 'x', M: [{ H: 'scoreboardHub', M: 'sendScoreboard', A: [{ S: 1, CS: [{ MID: 1, N: 'C1', T1: {}, T2: {}, SCS: [], LSC: null, D: 0, W: 0 }] }] }],
    })
    expect(states).toContain('active')
  })

  it('handles heartbeat message without emitting scoreboard', async () => {
    const c = await subscribedClient()
    const heard: CourtLive[][] = []
    c.on('scoreboard', (cs) => heard.push(cs))
    MockSocket.last!.simulateMessage({
      C: 'x', M: [{ H: 'scoreboardHub', M: 'heartbeat', A: [] }],
    })
    expect(heard.length).toBe(0)
  })

  it('ignores keep-alive frames (empty M array)', async () => {
    const c = await subscribedClient()
    const heard: CourtLive[][] = []
    c.on('scoreboard', (cs) => heard.push(cs))
    MockSocket.last!.simulateMessage({ C: 'x', M: [] })
    MockSocket.last!.simulateMessage({})
    expect(heard.length).toBe(0)
  })
})

describe('LiveScoreClient — reconnect + disable', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    MockSocket.last = null
  })
  afterEach(() => jest.useRealTimers())

  async function runToSubscribed() {
    const { fetchMock } = installMocks()
    fetchMock.mockResolvedValue(mockJsonOk({ ConnectionToken: 'TOK', ProtocolVersion: '1.5' }))
    const c = new LiveScoreClient()
    c.connect('GUID-R')
    await Promise.resolve(); await Promise.resolve()
    MockSocket.last!.simulateOpen()
    await Promise.resolve(); await Promise.resolve()
    return c
  }

  it('soft-disables after 8s with empty CS (subscribed but never active)', async () => {
    const c = await runToSubscribed()
    const states: string[] = []
    c.on('state', (s) => states.push(s))
    jest.advanceTimersByTime(8100)
    await Promise.resolve()
    expect(states).toContain('disabled')
  })

  it('does not soft-disable if a non-empty CS arrives in time', async () => {
    const c = await runToSubscribed()
    const states: string[] = []
    c.on('state', (s) => states.push(s))
    MockSocket.last!.simulateMessage({
      C: 'x', M: [{ H: 'scoreboardHub', M: 'sendScoreboard', A: [{ S: 1, CS: [{ MID: 1, N: 'C1', T1: {}, T2: {}, SCS: [], LSC: null, D: 0, W: 0 }] }] }],
    })
    jest.advanceTimersByTime(9000)
    await Promise.resolve()
    expect(states).not.toContain('disabled')
  })

  it('reconnects with back-off after socket close', async () => {
    await runToSubscribed()
    const firstSocket = MockSocket.last
    MockSocket.last!.simulateClose()
    jest.advanceTimersByTime(1100)
    await Promise.resolve(); await Promise.resolve()
    expect(MockSocket.last).not.toBeNull()
    expect(MockSocket.last).not.toBe(firstSocket)
  })

  it('goes to disabled after 5 failed reconnect attempts', async () => {
    const { fetchMock } = installMocks()
    fetchMock.mockResolvedValue(mockJsonOk({ ConnectionToken: 'TOK', ProtocolVersion: '1.5' }))
    const c = new LiveScoreClient()
    const states: string[] = []
    c.on('state', (s) => states.push(s))
    c.connect('GUID-X')
    await Promise.resolve(); await Promise.resolve()
    const backoffs = [1000, 2000, 4000, 8000, 15000, 15000]
    for (const ms of backoffs) {
      if (MockSocket.last) {
        MockSocket.last.simulateOpen()
        await Promise.resolve(); await Promise.resolve()
        MockSocket.last.simulateClose()
      }
      jest.advanceTimersByTime(ms + 100)
      await Promise.resolve(); await Promise.resolve()
    }
    expect(states).toContain('disabled')
  })

  it('disconnect() closes the socket and returns to idle', async () => {
    const c = await runToSubscribed()
    const states: string[] = []
    c.on('state', (s) => states.push(s))
    c.disconnect()
    expect(states).toContain('idle')
  })

  it('watchdog closes a silent socket after 45s and triggers reconnect', async () => {
    const c = await runToSubscribed()
    // Prove an active, healthy-looking connection before the stall.
    MockSocket.last!.simulateMessage({
      C: 'x', M: [{ H: 'scoreboardHub', M: 'sendScoreboard', A: [{ S: 1, CS: [{ MID: 1, N: 'C1', T1: {}, T2: {}, SCS: [], LSC: null, D: 0, W: 0 }] }] }],
    })
    const firstSocket = MockSocket.last
    // No inbound messages for 45+ seconds → watchdog fires → socket closes → reconnect scheduled.
    jest.advanceTimersByTime(60000)
    await Promise.resolve()
    jest.advanceTimersByTime(2000) // let the first reconnect back-off elapse
    await Promise.resolve(); await Promise.resolve()
    expect(MockSocket.last).not.toBe(firstSocket)
    void c
  })
})

// The event guard fails in two opposite ways and both are silent, so the BWF
// path passes an observer. BAT passes nothing, and must therefore execute none
// of it. Spec §2 / plan Task 8.
describe('matchLiveCourt join diagnostics', () => {
  const court = (over: Partial<CourtLive> = {}): CourtLive => live({
    matchId: 216, event: 'BS U13', courtName: '0G.AI 1', courtKey: '0gai1',
    playerIds: ['41864', '33317'], ...over,
  })
  const sched = (over: Partial<MatchEntry> = {}): MatchEntry => entry({
    draw: 'BS U13', court: 'Court C1',
    team1: [{ name: 'A', playerId: '41864' }],
    team2: [{ name: 'B', playerId: '33317' }],
    ...over,
  })
  const spy = (): LiveJoinDiag & { rejected: unknown[]; blank: unknown[] } => {
    const rejected: unknown[] = []
    const blank: unknown[] = []
    return {
      rejected, blank,
      onEventRejected: (i) => rejected.push(i),
      onBlankEvent: (i) => blank.push(i),
    }
  }

  it('reports a court refused because the event differs', () => {
    const d = spy()
    const map = new Map([['0gai1', court({ event: 'GS U15' })]])
    expect(matchLiveCourt(sched(), map, d)).toBeNull()
    expect(d.rejected).toHaveLength(1)
    expect(d.rejected[0]).toMatchObject({ matchId: 216, draw: 'BS U13', event: 'GS U15' })
    expect(d.blank).toHaveLength(0)
  })

  it('reports a join that happened with the event guard off', () => {
    const d = spy()
    const map = new Map([['0gai1', court({ event: '' })]])
    expect(matchLiveCourt(sched(), map, d)).not.toBeNull()
    expect(d.blank).toHaveLength(1)
    expect(d.rejected).toHaveLength(0)
  })

  it('reports a blank schedule draw too', () => {
    const d = spy()
    expect(matchLiveCourt(sched({ draw: '' }), new Map([['0gai1', court()]]), d)).not.toBeNull()
    expect(d.blank).toHaveLength(1)
  })

  it('stays quiet on a clean join', () => {
    const d = spy()
    expect(matchLiveCourt(sched(), new Map([['0gai1', court()]]), d)).not.toBeNull()
    expect(d.rejected).toHaveLength(0)
    expect(d.blank).toHaveLength(0)
  })

  it('stays quiet when no player id overlaps, whatever the events say', () => {
    const d = spy()
    const map = new Map([['0gai1', court({ event: 'GS U15', playerIds: ['99999'] })]])
    expect(matchLiveCourt(sched(), map, d)).toBeNull()
    expect(d.rejected).toHaveLength(0)
    expect(d.blank).toHaveLength(0)
  })

  // The BAT guarantee: no observer, so none of the reporting runs.
  it('does nothing at all when no observer is passed', () => {
    const map = new Map([['0gai1', court({ event: 'GS U15' })]])
    expect(() => matchLiveCourt(sched(), map)).not.toThrow()
    expect(matchLiveCourt(sched(), map)).toBeNull()
  })

  it('leaves the join outcome identical with and without an observer', () => {
    const map = new Map([['0gai1', court()]])
    const withOut = matchLiveCourt(sched(), map)
    const withDiag = matchLiveCourt(sched(), map, spy())
    expect(withDiag).toBe(withOut)
  })
})

// Spec §3 says a held final is shown "for that fixture". A result belongs to
// exactly one match, but the winner carries the same player ids into their next
// round, whose row is still unplayed (winner null) and shares the draw code --
// so matching a held court on player-id overlap alone puts a finished scoreline
// on a match that has not started. That is the spec's anti-goal, "A BWF
// player's score appearing on the wrong match".
describe('a held final belongs to one fixture only', () => {
  // Winner 87912 beat 35596 in the R32, from the observed Singapore feed.
  const heldR32 = (): CourtLive => live({
    matchId: 1581, courtKey: '0gai1', courtName: '0G.AI 1', event: 'MS-U19',
    playerIds: ['87912', '35596'], winner: 1, heldFinal: true,
    setScores: [{ t1: 21, t2: 8, winner: 1 }, { t1: 21, t2: 9, winner: 1 }],
  })
  const heldMap = () => new Map([['held:1581', heldR32()]])

  const r32Row = (over: Partial<MatchEntry> = {}): MatchEntry => entry({
    draw: 'MS-U19', round: 'R32', court: 'Now playing',
    team1: [{ name: 'Winner', playerId: '87912' }],
    team2: [{ name: 'Loser', playerId: '35596' }],
    ...over,
  })

  it('still joins its own fixture', () => {
    expect(matchLiveCourt(r32Row(), heldMap())?.matchId).toBe(1581)
  })

  it('does not join the winner next-round row in the same draw', () => {
    const r16 = entry({
      draw: 'MS-U19', round: 'R16', court: 'Now playing',
      team1: [{ name: 'Winner', playerId: '87912' }],
      team2: [{ name: 'Fresh Opponent', playerId: '11111' }],
    })
    expect(matchLiveCourt(r16, heldMap())).toBeNull()
  })

  it('does not join the loser row in another draw they are still in', () => {
    const otherDraw = entry({
      draw: 'MS-U19', round: 'R16', court: 'Now playing',
      team1: [{ name: 'Loser', playerId: '35596' }],
      team2: [{ name: 'Someone', playerId: '22222' }],
    })
    expect(matchLiveCourt(otherDraw, heldMap())).toBeNull()
  })

  it('does not join a doubles pair next-round row', () => {
    const heldDoubles = new Map([['held:1124', live({
      matchId: 1124, courtKey: '0gai2', courtName: '0G.AI 2', event: 'GD U15',
      playerIds: ['41864', '33317', '55501', '55502'], winner: 1, heldFinal: true,
      setScores: [{ t1: 21, t2: 15, winner: 1 }, { t1: 21, t2: 12, winner: 1 }],
    })]])
    const nextRound = entry({
      draw: 'GD U15', round: 'SF', court: 'Now playing',
      team1: [{ name: 'P1', playerId: '41864' }, { name: 'P2', playerId: '33317' }],
      team2: [{ name: 'N1', playerId: '77701' }, { name: 'N2', playerId: '77702' }],
    })
    expect(matchLiveCourt(nextRound, heldDoubles)).toBeNull()
  })

  it('still joins its own doubles fixture', () => {
    const heldDoubles = new Map([['held:1124', live({
      matchId: 1124, event: 'GD U15',
      playerIds: ['41864', '33317', '55501', '55502'], winner: 1, heldFinal: true,
      setScores: [{ t1: 21, t2: 15, winner: 1 }],
    })]])
    const ownRow = entry({
      draw: 'GD U15', round: 'QF', court: 'Now playing',
      team1: [{ name: 'P1', playerId: '41864' }, { name: 'P2', playerId: '33317' }],
      team2: [{ name: 'O1', playerId: '55501' }, { name: 'O2', playerId: '55502' }],
    })
    expect(matchLiveCourt(ownRow, heldDoubles)?.matchId).toBe(1124)
  })

  // Guards the size half of the check, which the cases above do not reach: when
  // the feed captured only one of the two players, the court's ids are a subset
  // of the next-round row's, so "every court id is in the row" is true and only
  // the count rules it out.
  it('does not join a next-round row when the held court captured one id only', () => {
    const partialHeld = new Map([['held:1581', live({
      matchId: 1581, event: 'MS-U19', playerIds: ['87912'], winner: 1, heldFinal: true,
      setScores: [{ t1: 21, t2: 8, winner: 1 }],
    })]])
    const r16 = entry({
      draw: 'MS-U19', round: 'R16', court: 'Now playing',
      team1: [{ name: 'Winner', playerId: '87912' }],
      team2: [{ name: 'Fresh Opponent', playerId: '11111' }],
    })
    expect(matchLiveCourt(r16, partialHeld)).toBeNull()
  })

  // The restriction must apply to held finals only: a court genuinely in play
  // still joins on overlap, because the scrape's player ids are often partial.
  it('leaves a live court joining on overlap alone', () => {
    const liveCourt = new Map([['0gai1', live({
      matchId: 1581, courtKey: '0gai1', event: 'MS-U19',
      playerIds: ['87912', '35596'],
    })]])
    const partialRow = entry({
      draw: 'MS-U19', round: 'R32', court: 'Now playing',
      team1: [{ name: 'Winner', playerId: '87912' }],
      team2: [{ name: 'Unknown', playerId: '' }],
    })
    expect(matchLiveCourt(partialRow, liveCourt)?.matchId).toBe(1581)
  })
})

