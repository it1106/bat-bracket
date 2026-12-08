// Pure URL search-parameter helpers for syncing tournament navigation state
// (?tournament=...&view=...&day=...&draw=...&q=...) so links can be shared and
// browser Back/Forward works across tournament views.

export type UrlViewMode = 'overview' | 'bracket' | 'matches'

export interface UrlNavState {
  tournament: string
  view: UrlViewMode
  day: string
  draw: string
  q: string
  /** Optional display name carried by external deep links for unlisted tournaments. */
  name?: string
  match?: string
}

const VALID_VIEWS = new Set<string>(['overview', 'bracket', 'matches'])

export function parseUrlState(search: string): UrlNavState {
  const params = new URLSearchParams(search)
  const tournament = (params.get('tournament') ?? '').trim()
  const rawView = (params.get('view') ?? '').trim()
  const view: UrlViewMode = VALID_VIEWS.has(rawView) ? (rawView as UrlViewMode) : 'matches'
  const day = (params.get('day') ?? '').trim()
  const draw = (params.get('draw') ?? '').trim()
  const q = params.get('q') ?? ''
  const name = params.get('name') ?? undefined
  const match = view === 'matches' && day ? params.get('match') : null
  return { tournament, view, day, draw, q, name, ...(match && { match }) }
}

export function buildUrlSearch(state: {
  tournament: string
  view: string
  day?: string
  draw?: string
  q?: string
  match?: string
}): string {
  const params = new URLSearchParams()
  if (state.tournament) {
    params.set('tournament', state.tournament)
    if (state.view === 'overview' || state.view === 'bracket') {
      params.set('view', state.view)
    }
    if (state.view === 'bracket') {
      if (state.draw) params.set('draw', state.draw)
    } else if (state.day) {
      params.set('day', state.day)
      if (state.view === 'matches' && state.match) params.set('match', state.match)
    }
  }
  const trimmedQ = (state.q ?? '').trim()
  if (trimmedQ) params.set('q', trimmedQ)
  const str = params.toString()
  return str ? `?${str}` : ''
}
