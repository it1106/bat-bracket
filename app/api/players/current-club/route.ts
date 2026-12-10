import { NextResponse } from 'next/server'
import { allowUpstream, tooManyRequests } from '@/lib/rate-limit'
import { readClubCache } from '@/lib/current-club/cache'
import { clubChangesFile, readClubChanges } from '@/lib/current-club/changes'
import { ASK_MAX_AGE_MS, refreshCurrentClub } from '@/lib/current-club/refresh'

export const maxDuration = 30
export const dynamic = 'force-dynamic'

/** The club (สโมสร) on a BAT player's profile, at most a week old: served
 *  from the cache, else fetched from BAT (which counts against the limit). */
/** This player's club moves, newest first. */
function changesOf(slug: string) {
  return readClubChanges(clubChangesFile()).filter(c => c.playerKey === slug).reverse()
    .map(({ fromClub, toClub, noticedAt, previousCheckAt }) => ({ fromClub, toClub, noticedAt, previousCheckAt }))
}

export async function GET(req: Request): Promise<Response> {
  const slug = new URL(req.url).searchParams.get('slug')
  if (!slug) return NextResponse.json({ error: 'slug required' }, { status: 400 })

  const cached = readClubCache()[slug]
  if (cached && Date.now() - Date.parse(cached.fetchedAt) < ASK_MAX_AGE_MS) {
    return NextResponse.json({ club: cached.club, checkedAt: cached.fetchedAt, source: 'cached', changes: changesOf(slug) })
  }
  if (!allowUpstream(req, 'current-club')) return tooManyRequests()

  const r = await refreshCurrentClub(slug)
  if (r.status === 'not_found') return NextResponse.json({ error: 'no BAT appearance' }, { status: 404 })
  if (r.status === 'failed') {
    return NextResponse.json({ error: r.error, ...(r.entry && { club: r.entry.club, checkedAt: r.entry.fetchedAt }) }, { status: 502 })
  }
  return NextResponse.json({ club: r.entry.club, checkedAt: r.entry.fetchedAt, source: r.status, changes: changesOf(slug) })
}
