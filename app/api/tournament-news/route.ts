import { NextResponse } from 'next/server'
import { readFileSync } from 'fs'
import { join } from 'path'
import { loadDiscovered } from '@/lib/discovery-store'
import { mergeForApi } from '@/lib/tournaments-merge'
import { parseTournamentsTxt } from '@/lib/tournaments-txt'
import { NEWS_MAX, recentlyAddedTournaments, recentUpdates } from '@/lib/tournament-news'
import { recentlyAddedManual, syncManualSeen } from '@/lib/manual-news'
import { loadNews } from '@/lib/site-news'
import { getTodayIso } from '@/lib/today'

export const dynamic = 'force-dynamic'

// GET /api/tournament-news  →  { tournaments: [{ id, name, addedAt }],
//                                updates: [{ id, kind, tournamentId, tournamentName, items, addedAt }] }
// Public: tournaments added in the last few days — found by discovery or
// listed by hand in tournaments.txt (lib/manual-news.ts) — and draws
// and schedules first published in that time, for the news pop-up. Each
// browser remembers which ids it has seen.
export async function GET() {
  let txt: ReturnType<typeof parseTournamentsTxt>
  try {
    txt = parseTournamentsTxt(readFileSync(join(process.cwd(), 'public', 'tournaments.txt'), 'utf-8'))
  } catch {
    txt = { manualEntries: [], denySet: new Set(), denyNamePatterns: [], levelOverrides: new Map() }
  }
  const discovered = await loadDiscovered()
  const visible = mergeForApi(txt.manualEntries, txt.denySet, discovered, txt.denyNamePatterns)
  const now = Date.now()
  // An unreadable or empty list must not become the baseline: everything
  // listed afterwards would then be announced as new.
  const manualSeen = txt.manualEntries.length > 0 ? await syncManualSeen(txt.manualEntries, now) : null
  const tournaments = [
    ...recentlyAddedTournaments(discovered, visible, now),
    ...(manualSeen ? recentlyAddedManual(manualSeen, visible, discovered, now) : []),
  ]
    .sort((a, b) => b.addedAt.localeCompare(a.addedAt))
    .slice(0, NEWS_MAX)
  const updates = recentUpdates(await loadNews(), visible, now, getTodayIso())
  return NextResponse.json({ tournaments, updates }, { headers: { 'Cache-Control': 'no-store' } })
}
