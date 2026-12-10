// player_club: a BAT player's club (สโมสร) from their profile, through the
// app's /api/players/current-club, plus the other affiliations they entered
// under in the last 12 months. Relative imports: see server.ts.
import type { MatchDbReader } from '../../lib/match-db/query'

export type Affiliation = { kind: string; name: string; lastPlayed: string; tournament: string }
export type PlayerClub = {
  name: string
  playerKey: string
  profileClub: string | null
  checkedAt: string | null
  affiliations: Affiliation[]
  /** Profile-club moves we noticed, newest first: the move happened between previousCheckAt and noticedAt. */
  changes: ClubMove[]
  /** One-way switches in the club names they entered under (evidence, dated to the tournaments either side), newest first. */
  entrySwitches: ReturnType<MatchDbReader['entrySwitches']>
  note?: string
}
export type ClubMove = { fromClub: string | null; toClub: string | null; noticedAt: string; previousCheckAt: string }

const MAX_CLUB_NAMES = 3
/** Under the LINE bot's 10 s tool limit; lookups run in parallel. */
const LOOKUP_TIMEOUT_MS = 7_000

async function profileClubViaApp(appUrl: string | null, key: string, fetchImpl: typeof fetch):
  Promise<{ club: string | null; checkedAt: string | null; changes?: ClubMove[]; note?: string }> {
  if (!appUrl) return { club: null, checkedAt: null, note: 'profile not checked: fetching disabled' }
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(new Error(`timed out after ${LOOKUP_TIMEOUT_MS / 1000} s`)), LOOKUP_TIMEOUT_MS)
  try {
    const res = await fetchImpl(`${appUrl.replace(/\/$/, '')}/api/players/current-club?slug=${encodeURIComponent(key)}`,
      { signal: ac.signal })
    const body = await res.json().catch(() => ({})) as { club?: string | null; checkedAt?: string; error?: string; changes?: ClubMove[] }
    if (res.ok) return { club: body.club ?? null, checkedAt: body.checkedAt ?? null, ...(body.changes && { changes: body.changes }) }
    return {
      club: body.club ?? null, checkedAt: body.checkedAt ?? null,
      note: `profile not checked now (app returned ${res.status}${body.error ? `: ${body.error}` : ''})${body.club !== undefined ? '; club is from the last check' : ''}`,
    }
  } catch (err) {
    return { club: null, checkedAt: null, note: `profile not checked: app unreachable (${err instanceof Error ? err.message : String(err)})` }
  } finally {
    clearTimeout(timer)
  }
}

/** Latest entry of each kind; for the club kind, each distinct name (max 3). */
function byKind(rows: ReturnType<MatchDbReader['affiliations']>): Affiliation[] {
  const out: Affiliation[] = []
  const seenKinds = new Set<string>()
  const seenClubs = new Set<string>()
  for (const r of rows) {
    if (r.kind === 'club') {
      if (seenClubs.has(r.club) || seenClubs.size >= MAX_CLUB_NAMES) continue
      seenClubs.add(r.club)
    } else {
      if (seenKinds.has(r.kind)) continue
      seenKinds.add(r.kind)
    }
    out.push({ kind: r.kind, name: r.club, lastPlayed: r.date, tournament: r.tournament })
  }
  return out
}

export async function playerClub(reader: MatchDbReader, opts: {
  player: string
  appUrl: string | null
  aliases?: Readonly<Record<string, string>>
  fetchImpl?: typeof fetch
  now?: Date
}): Promise<{ players: PlayerClub[] }> {
  const now = opts.now ?? new Date()
  const since = new Date(now.getTime() - 365 * 86_400_000).toISOString().slice(0, 10)
  const exact = reader.playerByKey('bat', opts.player.trim())
  const hits = exact ? [exact] : reader.findPlayer(opts.player, 20, opts.aliases).filter(h => h.provider === 'bat').slice(0, 5)
  const players = await Promise.all(hits.map(async (h): Promise<PlayerClub> => {
    const profile = await profileClubViaApp(opts.appUrl, h.playerKey, opts.fetchImpl ?? fetch)
    return {
      name: h.name, playerKey: h.playerKey, profileClub: profile.club, checkedAt: profile.checkedAt,
      affiliations: byKind(reader.affiliations(h.playerKey, since)),
      changes: profile.changes ?? reader.clubChanges(h.playerKey),
      entrySwitches: reader.entrySwitches(h.playerKey),
      ...(profile.note && { note: profile.note }),
    }
  }))
  return { players }
}
