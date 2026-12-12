import { NextResponse } from 'next/server'
import { getServerStatus } from '@/lib/server-status'
import { getPushStats } from '@/lib/push/stats'
import { deviceRows } from '@/lib/push/devices'
import { listRecords } from '@/lib/push/store'
import { readRecentSends } from '@/lib/push/recent-sends'
import { listAllTournaments } from '@/lib/tournaments-registry'
import { loadDiscovered } from '@/lib/discovery-store'
import { getTodayIso } from '@/lib/today'
import { getBatFetchStats } from '@/lib/bat-fetch-stats'
import { getPageviewStats } from '@/lib/pageview-stats'
import { getAllTimeHighs } from '@/lib/records'
import { getDailyHistory } from '@/lib/daily-history'
import { getBatLatency } from '@/lib/bat-latency'
import { getRestartInfo, memoryLimitBytes } from '@/lib/pm2-restarts'
import { getPlayerCacheStats } from '@/lib/player-cache-stats'
import { getSiteStats } from '@/lib/site-requests'
import { getCountryStats } from '@/lib/access-log'
import { getBrowserUsage } from '@/lib/browser-usage'
import { getBwfFetchStats, getBwfLatency } from '@/lib/bwf-fetch-stats'
import { getDiskUsage } from '@/lib/disk-usage'
import { getBatOutages } from '@/lib/bat-outages'
import { observeHigh } from '@/lib/records'
import { CPU_SAMPLE_MS } from '@/lib/server-status'
import { presence } from '@/lib/presence'
import { ensurePresenceLoaded } from '@/lib/presence-persist'
import { isLoggedIn } from '@/lib/bmstats-auth'
import { getDeploys } from '@/lib/deploys'
import { getTimelineTournaments } from '@/lib/timeline-tournaments'

export const dynamic = 'force-dynamic'

// Enough for any realistic crowd; keeps the response small if ids are sprayed.
const MAX_ONLINE_IDS = 200
const HISTORY_DAYS = 30
const MAX_DISK_ENTRIES = 10
const MAX_OUTAGES = 50

// GET /api/bmstats  →  host, worker, BAT request and visitor figures for the
// /bmstats status page. Read-only, and only for a logged-in session.
export async function GET(request: Request) {
  if (!isLoggedIn(request)) {
    return NextResponse.json(
      { error: 'login required' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } },
    )
  }
  ensurePresenceLoaded()
  const todayIso = getTodayIso()
  const monthAgo = new Date(Date.parse(todayIso) - (HISTORY_DAYS - 1) * 86_400_000).toISOString().slice(0, 10)
  const [server, browser, diskEntries, pushRecords, discovered, recentSends, tournaments] = await Promise.all([
    getServerStatus(),
    getBrowserUsage(CPU_SAMPLE_MS),
    getDiskUsage(),
    listRecords(),
    loadDiscovered().catch(() => null),
    readRecentSends(),
    getTimelineTournaments(monthAgo, todayIso).catch(() => []),
  ])
  // Most live tournaments are not in public/tournaments.txt: the site finds
  // them itself. Same two sources, same precedence, as alertTournaments().
  const tournamentNames = new Map<string, string>()
  for (const e of discovered?.entries ?? []) {
    if (e.name) tournamentNames.set(e.id.toUpperCase(), e.name)
  }
  for (const t of listAllTournaments()) {
    if (t.name) tournamentNames.set(t.id.toUpperCase(), t.name)
  }
  const { devices, total: deviceTotal } = deviceRows(
    pushRecords,
    (id) => tournamentNames.get(id.toUpperCase()) ?? null,
  )
  if (server.disk) observeHigh('diskUsed', server.disk.usedBytes)
  const now = Date.now()
  const peak = presence.peak(now)
  return NextResponse.json(
    {
      generatedAt: new Date(now).toISOString(),
      ...server,
      bat: getBatFetchStats(),
      pages: getPageviewStats(),
      highs: getAllTimeHighs(),
      history: getDailyHistory(HISTORY_DAYS),
      timeline: { deploys: getDeploys(), tournaments },
      latency: getBatLatency(),
      restarts: getRestartInfo(),
      memoryLimitBytes: memoryLimitBytes(),
      playerCache: getPlayerCacheStats(),
      push: { ...getPushStats(todayIso), devices, deviceTotal, recentSends },
      site: { ...getSiteStats(), countries: getCountryStats() },
      browser,
      bwf: getBwfFetchStats(),
      bwfLatency: getBwfLatency(),
      outages: getBatOutages(MAX_OUTAGES),
      diskEntries: diskEntries.slice(0, MAX_DISK_ENTRIES),
      visitors: {
        online: presence.count(now),
        peak: peak.count,
        peakAt: peak.at === null ? null : new Date(peak.at).toISOString(),
        users: presence.users(now),
        countries: presence.usersByCountry(now),
        platforms: presence.usersByPlatform(now),
        onlineIds: presence.online(now).slice(0, MAX_ONLINE_IDS).map(({ id, lastSeen, platform, country }) => ({
          id,
          lastSeenAt: new Date(lastSeen).toISOString(),
          platform,
          country,
        })),
      },
    },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}
