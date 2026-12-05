import { tournamentsForQuery, filterWithRosters, type NameIndex } from '@/lib/playerTournamentFilter'

const idx: NameIndex = [
  { names: ['Somchai Rakdee', 'สมชาย รักดี'], tournamentIds: ['T1', 'T2'] },
  { names: ['Ann Lee'], tournamentIds: ['T2', 'T3'] },
  { names: ['Ben Kim'], tournamentIds: ['T4'] },
]

const ids = (r: Set<string> | null) => (r ? Array.from(r).sort() : null)

describe('tournamentsForQuery', () => {
  it('returns the tournaments of players whose name contains the term', () => {
    expect(ids(tournamentsForQuery([['somchai']], idx))).toEqual(['T1', 'T2'])
  })

  it('matches alternate (Thai) names, case-insensitively', () => {
    expect(ids(tournamentsForQuery([['สมชาย']], idx))).toEqual(['T1', 'T2'])
    expect(ids(tournamentsForQuery([['ANN LEE']], idx))).toEqual(['T2', 'T3'])
  })

  it('unions | alternatives within a group', () => {
    expect(ids(tournamentsForQuery([['ann lee', 'ben']], idx))).toEqual(['T2', 'T3', 'T4'])
  })

  it('intersects & groups', () => {
    expect(ids(tournamentsForQuery([['somchai'], ['ann']], idx))).toEqual(['T2'])
  })

  it('ignores groups that match no player (club, round)', () => {
    expect(ids(tournamentsForQuery([['somchai'], ['qf']], idx))).toEqual(['T1', 'T2'])
    expect(ids(tournamentsForQuery([['somchai'], ['kasemsak badminton']], idx))).toEqual(['T1', 'T2'])
  })

  it('is null (no filter) when nothing matches a player', () => {
    expect(tournamentsForQuery([['kba']], idx)).toBeNull()
    expect(tournamentsForQuery([], idx)).toBeNull()
  })

  it('matches from the start of a word only, so a club code is not found inside a name', () => {
    const withAkbar: NameIndex = [...idx, { names: ['Alif AKBAR M'], tournamentIds: ['T9'] }]
    expect(tournamentsForQuery([['kba']], withAkbar)).toBeNull()
    expect(ids(tournamentsForQuery([['akb']], withAkbar))).toEqual(['T9'])
    expect(ids(tournamentsForQuery([['rakd']], idx))).toEqual(['T1', 'T2'])
  })

  it('ignores terms shorter than 3 characters', () => {
    expect(tournamentsForQuery([['an']], idx)).toBeNull()
  })
})

describe('filterWithRosters', () => {
  const rosters = new Map<string, string[] | null>([
    ['up1', ['Somchai Rakdee', 'Zed Zhou']],
    ['up2', ['Zed Zhou']],
    ['up3', null],
  ])

  it('adds running/upcoming tournaments whose roster has the player', () => {
    expect(ids(filterWithRosters([['somchai']], idx, rosters))).toEqual(['T1', 'T2', 'UP1', 'UP3'])
  })

  it('keeps open tournaments with no roster yet, since nobody can tell', () => {
    expect(ids(filterWithRosters([['zed']], idx, rosters))).toEqual(['UP1', 'UP2', 'UP3'])
  })

  it('finds a player who is only in an upcoming roster', () => {
    expect(ids(filterWithRosters([['zed'], ['somchai']], idx, rosters))).toEqual(['UP1', 'UP3'])
  })

  it('stays null (no filter) when no term names a player', () => {
    expect(filterWithRosters([['kba']], idx, rosters)).toBeNull()
  })
})
