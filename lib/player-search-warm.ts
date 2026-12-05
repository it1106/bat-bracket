// Keeps the search box's tournament filter (/api/players/tournaments) warm, so
// the first player search after a deploy doesn't wait ~13 s. That wait is the
// route loading and flattening the ~130 MB player indexes and reading the BAT
// entry roster of every open tournament. Both stay in this worker's memory
// once done, so one call through the route with a throwaway query warms
// everything a real search needs. Run at boot and on the 4-minute warmer
// tick: the tick picks up newly discovered tournaments and a rebuilt index,
// and costs next to nothing when all is already loaded.

const MAX_OPEN = 30 // the route's limit, as the page sends it

// Three letters is the shortest term the route looks up; this one matches no
// player, so the call just loads data and returns.
const WARM_QUERY = JSON.stringify([['zzzzqx']])

interface ListedTournament { id: string; done?: boolean }

/** The running and upcoming tournament ids the dropdown would send, from an
 *  /api/tournaments response. */
export function openTournamentIds(body: unknown): string[] {
  const list = Array.isArray(body)
    ? body
    : (body && typeof body === 'object' && Array.isArray((body as { tournaments?: unknown }).tournaments))
      ? (body as { tournaments: unknown[] }).tournaments
      : []
  return (list as ListedTournament[])
    .filter((t) => t && typeof t.id === 'string' && !t.done)
    .map((t) => t.id.toUpperCase())
    .slice(0, MAX_OPEN)
}

/** One warm-up pass through the server's own routes. `headers` carries the
 *  server token, so the route's upstream limit never holds the rosters back.
 *  Never throws. */
export async function warmPlayerSearch(
  origin: string,
  headers: () => Record<string, string>,
): Promise<{ ok: boolean; open: number; ms: number }> {
  const started = Date.now()
  try {
    const listRes = await fetch(`${origin}/api/tournaments`, { headers: headers() })
    if (!listRes.ok) return { ok: false, open: 0, ms: Date.now() - started }
    const open = openTournamentIds(await listRes.json())
    const url = `${origin}/api/players/tournaments?g=${encodeURIComponent(WARM_QUERY)}&open=${encodeURIComponent(open.join(','))}`
    const res = await fetch(url, { headers: headers() })
    await res.arrayBuffer()
    return { ok: res.ok, open: open.length, ms: Date.now() - started }
  } catch {
    return { ok: false, open: 0, ms: Date.now() - started }
  }
}
