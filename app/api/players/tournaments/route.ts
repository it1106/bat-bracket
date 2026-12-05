import { NextResponse } from 'next/server'
import { readIndexCache } from '@/lib/player-index-cache'
import { filterWithRosters, type NameIndex } from '@/lib/playerTournamentFilter'
import { openTournamentRoster } from '@/lib/openTournamentRoster'
import { resolveRef } from '@/lib/tournaments-registry'
import { upstreamGate } from '@/lib/rate-limit'
import { isTournamentId } from '@/lib/api-params'
import type { PlayerIndex } from '@/lib/types'

// GET /api/players/tournaments?g=[["somchai"],["ann","ben"]]&open=ID,ID
//   → { ids: string[] | null }
// `g` is the search box's query as parseSearchQuery gives it (AND-groups of
// OR-terms, aliases already expanded in the browser). `open` lists the
// running and upcoming tournaments in the dropdown. `ids` are the finished
// tournaments those players played in (BAT and BWF player indexes) plus the
// open ones whose known entrants include them (an open one with no entrant
// data yet is left out); null when no term names a player, meaning "don't
// filter".

const MAX_GROUPS = 10
const MAX_TERMS = 10
const MAX_TERM_LEN = 80
const MAX_OPEN = 30

// Flattened name list per index object. readIndexCache hands back the same
// object until the file changes, so this rebuilds only after an index rebuild.
const flat = new WeakMap<PlayerIndex, NameIndex>()
function namesOf(idx: PlayerIndex): NameIndex {
  let out = flat.get(idx)
  if (!out) {
    out = Object.values(idx.players).map((p) => ({
      names: [p.displayName, ...p.altNames],
      tournamentIds: p.tournaments.map((t) => t.tournamentId),
    }))
    flat.set(idx, out)
  }
  return out
}

function parseGroups(raw: string | null): string[][] | null {
  if (!raw) return null
  let v: unknown
  try { v = JSON.parse(raw) } catch { return null }
  if (!Array.isArray(v) || v.length > MAX_GROUPS) return null
  const groups: string[][] = []
  for (const g of v) {
    if (!Array.isArray(g) || g.length > MAX_TERMS) return null
    if (!g.every((t) => typeof t === 'string' && t.length <= MAX_TERM_LEN)) return null
    groups.push(g as string[])
  }
  return groups
}

function parseOpen(raw: string | null): string[] | null {
  if (!raw) return []
  const ids = raw.split(',').map((s) => s.trim()).filter(Boolean)
  if (ids.length > MAX_OPEN || !ids.every(isTournamentId)) return null
  return ids
}

export async function GET(req: Request) {
  const params = new URL(req.url).searchParams
  const groups = parseGroups(params.get('g'))
  const open = parseOpen(params.get('open'))
  if (!groups || !open) return NextResponse.json({ error: 'bad query' }, { status: 400 })
  const [bat, bwf] = await Promise.all([readIndexCache('bat'), readIndexCache('bwf')])
  const index: NameIndex = [...(bat ? namesOf(bat) : []), ...(bwf ? namesOf(bwf) : [])]
  // One upstream allowance for the whole request, however many BAT rosters
  // it ends up reading; a roster already read is free.
  const mayAskBat = upstreamGate(req, 'players-tournaments')
  const rosters = new Map<string, string[] | null>()
  await Promise.all(open.map(async (id) => {
    const provider = resolveRef(id)?.provider === 'bwf' ? 'bwf' : 'bat'
    rosters.set(id.toUpperCase(), await openTournamentRoster(id, provider, mayAskBat).catch(() => null))
  }))
  const ids = filterWithRosters(groups, index, rosters)
  return NextResponse.json({ ids: ids ? Array.from(ids) : null })
}
