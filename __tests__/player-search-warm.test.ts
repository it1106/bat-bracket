import { openTournamentIds, warmPlayerSearch } from '@/lib/player-search-warm'

describe('openTournamentIds', () => {
  it('takes the unfinished tournaments, upper-cased, like the dropdown sends them', () => {
    expect(openTournamentIds([
      { id: 'aaa', name: 'A' },
      { id: 'bbb', name: 'B', done: true },
      { id: 'CCC', name: 'C' },
    ])).toEqual(['AAA', 'CCC'])
  })

  it('accepts the list wrapped in { tournaments }', () => {
    expect(openTournamentIds({ tournaments: [{ id: 'x', name: 'X' }] })).toEqual(['X'])
  })

  it('caps at 30, the route limit', () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ id: `t${i}`, name: '' }))
    expect(openTournamentIds(many)).toHaveLength(30)
  })

  it('is empty for anything that is not a list', () => {
    expect(openTournamentIds(null)).toEqual([])
    expect(openTournamentIds({ error: 'x' })).toEqual([])
  })
})

describe('warmPlayerSearch', () => {
  const realFetch = global.fetch
  afterEach(() => { global.fetch = realFetch })

  it('asks the search route once with every open tournament, using the server token', async () => {
    const calls: Array<{ url: string; headers: unknown }> = []
    global.fetch = jest.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), headers: init?.headers })
      if (String(url).endsWith('/api/tournaments')) {
        return new Response(JSON.stringify([{ id: 'a1', name: 'A' }, { id: 'b2', name: 'B', done: true }, { id: 'c3', name: 'C' }]))
      }
      return new Response(JSON.stringify({ ids: [] }))
    }) as typeof fetch

    const res = await warmPlayerSearch('http://127.0.0.1:3000', () => ({ 'x-token': 't' }))

    expect(res).toEqual(expect.objectContaining({ ok: true, open: 2 }))
    expect(calls).toHaveLength(2)
    const search = new URL(calls[1].url)
    expect(search.pathname).toBe('/api/players/tournaments')
    expect(search.searchParams.get('open')).toBe('A1,C3')
    expect(JSON.parse(search.searchParams.get('g') ?? '')).toEqual([[expect.any(String)]])
    expect(calls[1].headers).toEqual({ 'x-token': 't' })
  })

  it('reports a failure instead of throwing', async () => {
    global.fetch = jest.fn(async () => { throw new Error('down') }) as typeof fetch
    await expect(warmPlayerSearch('http://127.0.0.1:3000', () => ({}))).resolves.toEqual(expect.objectContaining({ ok: false }))
  })
})
