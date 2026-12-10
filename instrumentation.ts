export async function register() {
  // Time every request the server answers, for the status page. Installed in
  // every Node deployment, before anything else can start serving.
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { installRequestTimer } = await import('./lib/request-timer')
    installRequestTimer()
  }
  if (process.env.NEXT_RUNTIME === 'nodejs' && !process.env.VERCEL) {
    const dns = await import('dns')
    dns.setDefaultResultOrder('ipv4first')

    // The token the server's own calls carry (lib/internal-token). Made now
    // rather than on first use, so it is on disk for a manual call and a
    // failure to make it shows at boot, not when rankings quietly stop.
    const { ensureInternalToken } = await import('./lib/internal-token')
    if (!ensureInternalToken()) {
      console.warn('[internal-token] none could be made: the ranking refresh and schedule warmer will be refused')
    }

    const { prewarmDrawsCache } = await import('./lib/draws-cache')
    const { prewarmBracketCache, restoreBracketStore } = await import('./lib/bracket-cache')
    const { prewarmEventBundleCache } = await import('./lib/event-bundle-cache')
    const { prewarmMatchesFullCache, warmActiveFullSchedules } = await import('./lib/matches-full-cache')
    const { setMatchesFull } = await import('./lib/matches-full-memcache')
    const { runDiscoveryCycle, buildDefaultDeps } = await import('./lib/discovery-runner')
    const { getBangkokHour } = await import('./lib/today')

    const { listAllTournaments } = await import('./lib/tournaments-registry')

    const { rebuildAll, makeOriginDayFetcher } = await import('./lib/player-index-rebuild')
    const { shouldRebuildIndex } = await import('./lib/index-rebuild-policy')
    // When this worker last rebuilt the player index (boot or tick).
    let lastIndexRebuildAt: number | null = null

    ;(async () => {
      // Saved brackets first: the schedule pre-warm below looks up each live
      // draw's bracket and would otherwise refetch them all from BAT.
      try {
        await restoreBracketStore()
      } catch (err) {
        console.warn('[bracket-cache] early restore failed:', err)
      }
      const { activeData: bootActiveData } = await prewarmMatchesFullCache()
      // Seed the route's in-memory full-schedule cache from the schedules
      // prewarm just fetched, so the first user request to this worker doesn't
      // pay the cold ~3-5s BAT fetch. Free: the data is already in hand.
      for (const [id, data] of Array.from(bootActiveData)) setMatchesFull(id, data)
      console.log(`[matches-full-cache] boot-seed: ${bootActiveData.size} active tournament(s)`)
      await prewarmDrawsCache()
      await prewarmBracketCache()
      await prewarmEventBundleCache()

      // Build the cross-tournament player index from the now-warm caches.
      // ensureDay self-fetches any day not yet pinned (fresh server) via the
      // local matches route. Idempotent: skips providers whose sourceVersion
      // is unchanged, so reboots with a warm cache are cheap.
      try {
        const port = process.env.PORT || '3000'
        const origin = `http://127.0.0.1:${port}`
        const result = await rebuildAll({ ensureDay: makeOriginDayFetcher(origin), activeData: bootActiveData })
        lastIndexRebuildAt = Date.now()
        console.log(`[player-index] boot rebuild: ${JSON.stringify(result)}`)
      } catch (err) {
        console.warn('[player-index] boot rebuild failed:', err)
      }
      // Warm the search box's tournament filter now the index is built: load
      // the player indexes and read the BAT entry rosters of open tournaments,
      // so the first player search after a deploy is fast.
      try {
        const { warmPlayerSearch } = await import('./lib/player-search-warm')
        const { internalHeaders } = await import('./lib/internal-token')
        const port = process.env.PORT || '3000'
        const w = await warmPlayerSearch(`http://127.0.0.1:${port}`, internalHeaders)
        console.log(`[player-search] boot warm: ok=${w.ok} open=${w.open} ms=${w.ms}`)
      } catch (err) {
        console.warn('[player-search] boot warm failed:', err)
      }
      // Preload stats cache for every already-pinned tournament. The
      // generator is a no-op when an envelope is already current, so this
      // pass is cheap on subsequent boots — it only does real work for the
      // tail of tournaments that pinned without anyone ever opening their
      // stats panel.
      try {
        const port = process.env.PORT || '3000'
        const origin = `http://127.0.0.1:${port}`
        const { ensureStatsCachedForTournament } = await import('./lib/stats-generator')
        const fs = await import('fs')
        const path = await import('path')
        const fullDir = path.join(process.cwd(), '.cache', 'full')
        const files = await fs.promises.readdir(fullDir).catch(() => [] as string[])
        const ids = files
          .filter(f => f.endsWith('.json'))
          .map(f => f.replace(/\.json$/, '').toUpperCase())
        let wrote = 0, fresh = 0, skip = 0
        for (const id of ids) {
          const res = await ensureStatsCachedForTournament(id, origin)
          if (res === 'wrote') wrote++
          else if (res === 'fresh') fresh++
          else skip++
        }
        console.log(`[stats-cache] boot preload: wrote=${wrote} fresh=${fresh} skip=${skip} total=${ids.length}`)
      } catch (err) {
        console.warn('[stats-cache] boot preload failed:', err)
      }
      // BWF: prime Chromium context so first user request doesn't pay cold-start.
      // Skip if no BWF tournament is currently active — Chromium otherwise sits
      // around using ~250-500 MB for nothing. The first real BWF request will
      // prime lazily via primeIfNeeded() if one ever comes in.
      const hasActiveBwf = listAllTournaments().some((t) => t.provider === 'bwf' && !t.done)
      if (!hasActiveBwf) {
        console.log('[instrumentation] BWF prime skipped (no active BWF tournament)')
      } else {
        try {
          const { primeIfNeeded } = await import('./lib/providers/bwf/cf-context')
          await primeIfNeeded()
          console.log('[instrumentation] BWF CF context primed')
        } catch (err) {
          console.warn('[instrumentation] BWF prime failed (BWF tournaments will 503 until manual retry):', err)
        }
      }
    })().catch((err) => console.warn('[instrumentation] prewarm error:', err))

    // Per-worker warmer for the full schedule AND today's per-day view, so a
    // user's first reach never hits a cold cache. NOT leader-gated: the
    // memcaches are per-process, so every worker must keep its own copy hot. It
    // does no disk writes (pinning stays leader-only below), so running on all
    // workers can't race. The 4-min cadence sits just under the 5-min memcache
    // TTLs so entries are refreshed before they can expire — no cold gap.
    const warmOrigin = `http://127.0.0.1:${process.env.PORT || '3000'}`
    const { internalHeaders: warmHeaders } = await import('./lib/internal-token')
    const warmTick = async () => {
      try {
        const r = await warmActiveFullSchedules()
        // Snapshot of today's and upcoming matches for the batmatch-db MCP
        // server (lib/match-db/live), from the schedules just warmed.
        const { refreshLiveSchedule } = await import('./lib/match-db/live-writer')
        await refreshLiveSchedule(r.warmedIds)
        // Warm today's per-day view for active tournaments playing today, via
        // the route (origin fetch) so it reuses the day fetch + bracket
        // enrichment + gzip and seeds the same matchesDayCache users read.
        // fresh=1 refreshes the entry each tick before the calm TTL lapses (no
        // cold gap); calm days stay hot, live days (60s TTL) get refreshed too —
        // harmless, their own viewers keep them warm regardless. On a multi-
        // worker cluster this only warms whichever worker the origin call lands
        // on; prod runs a single worker, so it self-warms.
        let today = 0
        let todayFail = 0
        for (const t of r.todayTargets) {
          try {
            // With the server token: a visitor's fresh=1 is held back, the
            // warmer's never is (see /api/matches).
            const res = await fetch(
              `${warmOrigin}/api/matches?tournament=${encodeURIComponent(t.id)}&date=${encodeURIComponent(t.date)}&fresh=1`,
              { headers: warmHeaders() },
            )
            if (res.ok) today++
            else todayFail++
          } catch {
            todayFail++
          }
        }
        if (r.warmed > 0 || r.failed > 0 || today > 0 || todayFail > 0) {
          console.log(`[matches-warm] full(warmed=${r.warmed} skipped=${r.skipped} failed=${r.failed}) today(warmed=${today} failed=${todayFail})`)
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'unknown'
        console.warn(`[matches-warm] tick failed: ${msg}`)
      }
      // Keep the search box's tournament filter warm too: rosters of newly
      // discovered tournaments and a rebuilt player index get loaded here
      // rather than by someone's search. Near-free when nothing changed.
      const { warmPlayerSearch } = await import('./lib/player-search-warm')
      const w = await warmPlayerSearch(warmOrigin, warmHeaders)
      if (!w.ok || w.ms > 2000) console.log(`[player-search] warm: ok=${w.ok} open=${w.open} ms=${w.ms}`)
    }
    setInterval(warmTick, 4 * 60 * 1000)

    // BAT outage probe: asks BAT for its front page when nothing else has
    // asked it lately (every minute while it is down, every five when the
    // site is quiet), so /bmstats sees an outage at a quiet hour and times its
    // end. Normal traffic resets the clock, so a busy site never probes. The
    // front page, because it is served by the same application as the
    // tournament pages: robots.txt kept answering 200 during an outage.
    const { probeDue } = await import('./lib/bat-outages')
    const { batFetch } = await import('./lib/bat-fetch')
    const probeTick = async () => {
      if (!probeDue(Date.now())) return
      try {
        const res = await batFetch('probe', 'https://bat.tournamentsoftware.com/', { timeoutMs: 15_000 })
        await res.arrayBuffer()
      } catch { /* batFetch has already recorded the failure */ }
    }
    setInterval(probeTick, 60 * 1000).unref?.()

    // BWF Chromium recycle heartbeat — PER-WORKER, deliberately NOT leader-gated.
    // A browser is a per-process resource and primeIfNeeded() can launch one on
    // ANY worker (boot prime + lazy per-request prime), so every worker must
    // recycle its own — a leader-only tick can't close a browser a non-leader
    // holds (that gap was part of the 22 Jun OOM). primeIfNeeded() only re-primes
    // after PRIME_TTL_MS, so idle periods could let a browser drift past the cap;
    // this poke every 5 min honors the TTL regardless of demand. When no BWF
    // tournament is active a browser may still be open from a sparse request
    // (users viewing finished events) — left open, bwfbadminton.com's ad/analytics
    // JS leaks ~1 GB per ~30 min (the overnight container-memory spike), so close
    // it outright; the next request re-primes cold. Does no disk writes, so
    // running on every worker is race-free (same rationale as the warmer above).
    const bwfRecycleTick = async () => {
      const hasActiveBwf = listAllTournaments().some((t) => t.provider === 'bwf' && !t.done)
      try {
        const cf = await import('./lib/providers/bwf/cf-context')
        if (hasActiveBwf) await cf.primeIfNeeded()
        else await cf.closeContext()
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'unknown'
        console.warn(`[bwf-recycle] tick failed: ${msg}`)
      }
    }
    setInterval(bwfRecycleTick, 5 * 60 * 1000)

    // Leader election for the once-per-cluster jobs (discovery cycle + ranking
    // polls), which fetch upstream and write shared disk caches — running them
    // on multiple workers means double scraping and write races. The old gate
    // keyed on NODE_APP_INSTANCE === '0', but PM2 reassigns that index across
    // reloads (a single worker drifts to '1' after an odd number of reloads),
    // silently dropping the leader. Instead each worker maintains a heartbeat
    // lease: whoever holds a non-stale lease is the leader. Index-independent,
    // and self-healing — if the leader dies, another worker takes over once the
    // lease ages past LEASE_TTL_MS. `amLeader` is re-checked per tick (not once
    // at boot) so leadership can transfer mid-process.
    const { acquireOrRenewLease } = await import('./lib/leader-lease')
    const { join: joinPath } = await import('path')
    const LEASE_FILE = joinPath(process.cwd(), '.cache', 'ranking-leader.lock')
    const LEASE_TTL_MS = 60_000
    const LEASE_HEARTBEAT_MS = 20_000
    const leaderId = `${process.pid}-${Date.now()}`
    let amLeader = false
    const renewLease = async () => {
      try {
        const was = amLeader
        amLeader = await acquireOrRenewLease(LEASE_FILE, leaderId, Date.now(), LEASE_TTL_MS)
        if (amLeader !== was) console.log(`[leader] ${amLeader ? 'acquired' : 'released'} lease id=${leaderId}`)
      } catch (err) {
        amLeader = false
        console.warn('[leader] lease renew failed:', err instanceof Error ? err.message : err)
      }
    }
    await renewLease()
    setInterval(renewLease, LEASE_HEARTBEAT_MS)

    // Match alerts: once a minute, only on the worker that holds the lease.
    // Does nothing (and starts no timer) when the push keys are not set.
    try {
      const { startPushWatcher } = await import('./lib/push/watcher')
      await startPushWatcher({ isLeader: () => amLeader, origin: `http://127.0.0.1:${process.env.PORT || '3000'}` })
    } catch (err) {
      console.warn('[push] watcher failed to start:', err instanceof Error ? err.message : err)
    }

    // A reload cannot take leadership immediately: the outgoing worker's lease
    // stays live until it ages past LEASE_TTL_MS, so a fresh worker only wins
    // ~a minute in. Boot kicks that sampled `amLeader` once at 30-45s therefore
    // always lost that race, and the first discovery cycle and U15 self-heal
    // after EVERY deploy were silently skipped — the cohort then waited out a
    // full 30-minute tick with stale data on the page. Wait for the handover
    // instead of sampling it. Non-leaders simply give up when it times out.
    const BOOT_LEADER_WAIT_MS = 2 * LEASE_TTL_MS
    const waitForLeadership = async (): Promise<boolean> => {
      const deadline = Date.now() + BOOT_LEADER_WAIT_MS
      while (!amLeader && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 2_000))
      }
      return amLeader
    }
    {
      const deps = buildDefaultDeps()
      const port = process.env.PORT || '3000'
      const origin = `http://127.0.0.1:${port}`
      // A club change found overnight waits here for the first daytime rebuild.
      let clubsChangedSinceRebuild = false
      const tick = async () => {
        if (!amLeader) return
        try {
          // Profile clubs of active BAT players, every 14 days (at most 6 per tick,
          // none while BAT is down; see lib/current-club/refresh).
          // Runs around the clock, the quiet window included.
          const { sweepCurrentClubs } = await import('./lib/current-club/refresh')
          const clubs = await sweepCurrentClubs().catch(() => ({ changed: false }))
          if (clubs.changed) clubsChangedSinceRebuild = true
          const h = getBangkokHour()
          if (h >= 0 && h < 8) {
            console.log('[discovery] quiet window, skipping')
            return
          }
          await runDiscoveryCycle(deps)
          // Upcoming BAT events for the match DB (at most every 3 hours). A change to
          // the list or a level rebuilds below, even with no tournament in play.
          const { refreshUpcomingBatEvents } = await import('./lib/upcoming/refresh')
          const upcoming = await refreshUpcomingBatEvents().catch(() => ({ changed: false }))
          // Pin any tournament that has just finished (every match-day now in
          // the past) and rebuild the player index, so completed events appear
          // in profiles and leaderboards without waiting for a redeploy. This
          // is checked on the discovery cadence (every 15 min, modulo the
          // overnight quiet window); rebuildAll is itself a no-op when the
          // source version is unchanged.
          const { newlyPinned, activeData } = await prewarmMatchesFullCache()
          if (newlyPinned.length > 0) {
            console.log(`[auto-rebuild] tournaments completed: ${newlyPinned.join(', ')}`)
          }
          // Straight away when a tournament finishes; otherwise at most hourly
          // while one is in play (see lib/index-rebuild-policy).
          if (upcoming.changed || clubsChangedSinceRebuild || shouldRebuildIndex({
            newlyFinished: newlyPinned.length,
            liveTournaments: activeData.size,
            lastRebuildAt: lastIndexRebuildAt,
            now: Date.now(),
          })) {
            const result = await rebuildAll({ ensureDay: makeOriginDayFetcher(origin), activeData })
            lastIndexRebuildAt = Date.now()
            clubsChangedSinceRebuild = false
            console.log(`[auto-rebuild] player index rebuilt: ${JSON.stringify(result)}`)
          }
          // Newly-pinned tournaments: preload their stats so the first user
          // to open the panel gets the cached aggregate, not a fresh compute.
          if (newlyPinned.length > 0) {
            const { ensureStatsCachedForTournament } = await import('./lib/stats-generator')
            for (const id of newlyPinned) {
              const res = await ensureStatsCachedForTournament(id.toUpperCase(), origin)
              console.log(`[stats-cache] tick newlyPinned id=${id} status=${res}`)
            }
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'unknown'
          console.warn(`[discovery] tick failed: ${msg}`)
        }
      }
      setTimeout(async () => { if (await waitForLeadership()) await tick() }, 30_000)
      setInterval(tick, 15 * 60 * 1000)

      // Ranking weekly refresh — one poll per provider. Each upstream
      // publishes once a week (BAT on Tuesday, BWF on Wednesday in BKK
      // time); we cheaply peek the overview page every 30 min inside the
      // configured window and only fire the full per-category refresh
      // when publishDate changes. See lib/ranking/scheduler.ts.
      const { decideTick, decideBootKick, shouldRefresh } = await import('./lib/ranking/scheduler')
      const { PROVIDER_CONFIG } = await import('./lib/ranking/config')
      const { getBangkokClock } = await import('./lib/today')
      const { rankingFetch } = await import('./lib/ranking/fetch')
      const { parsePublishDate } = await import('./lib/ranking/scraper')
      const { readRankingCache } = await import('./lib/ranking/cache')
      const { selfHealU15Backfill } = await import('./lib/ranking/u15-backfill')
      const { internalHeaders } = await import('./lib/internal-token')

      const peekAndMaybeRefresh = async (provider: 'bat' | 'bwf') => {
        const cfg = PROVIDER_CONFIG[provider]
        try {
          // Peek every series the provider publishes (BAT: Open + Junior).
          // A refresh fires when ANY of them moved — they publish on the same
          // day but nothing upstream guarantees they stay in lockstep.
          const cached = await readRankingCache(provider)
          const cacheAgeMs = cached ? Date.now() - new Date(cached.scrapedAt).getTime() : null
          const changes: string[] = []
          let anyOk = false
          for (const series of cfg.series) {
            const overviewRes = await rankingFetch(provider, 'poll-overview', cfg.overviewUrl(series.id))
            if (!overviewRes.ok) {
              console.log(`[ranking/${provider}/poll] series ${series.id} overview status=${overviewRes.status}, skipping`)
              continue
            }
            anyOk = true
            const html = await overviewRes.text()
            const upstreamPublishDate = parsePublishDate(html)
            const cachedPublishDate =
              cached?.series?.find(s => s.seriesId === series.id)?.publishDate ?? cached?.publishDate ?? null
            if (shouldRefresh(cachedPublishDate, upstreamPublishDate, cacheAgeMs, cfg.pollSchedule.staleBootKickMs)) {
              changes.push(cachedPublishDate === upstreamPublishDate
                ? `${series.id}: in-place revision suspected (cacheAge>${(cfg.pollSchedule.staleBootKickMs / 86_400_000).toFixed(0)}d)`
                : `${series.id}: new publishDate ${cachedPublishDate ?? '(none)'} -> ${upstreamPublishDate || '(unparsable)'}`)
            }
          }
          if (!anyOk) {
            console.log(`[ranking/${provider}/poll] no series overview reachable, skipping`)
            return
          }
          if (changes.length === 0) {
            console.log(`[ranking/${provider}/poll] all series unchanged and cache fresh, no refresh`)
            return
          }
          console.log(`[ranking/${provider}/poll] triggering refresh: ${changes.join('; ')}`)
          // The refresh route answers only the server's own token.
          const refreshRes = await fetch(`${origin}/api/ranking/${provider}/refresh?force=true`, { method: 'POST', headers: internalHeaders() })
          const body = await refreshRes.text()
          console.log(`[ranking/${provider}/poll] refresh status=${refreshRes.status} body=${body.slice(0, 200)}`)
          // The U15 projected cohort is filled by selfHealBat() below — it runs
          // every tick (not only on a publishDate change), so a new publication,
          // a deploy that lands after one, or a sweep cut short by a restart all
          // converge back to 100% without a manual run.
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'unknown'
          console.warn(`[ranking/${provider}/poll] tick failed: ${msg}`)
        }
      }

      // Keep the U15 projected-ranking cohort current. Readiness is publishDate-
      // only, so this is a cheap no-op read whenever the cohort is already
      // complete; it fetches (paced, single-flight, bounded back-off) only when
      // a player's detail is missing or for an old publication. Leader-only.
      const selfHealBat = async () => {
        if (!amLeader) return
        try {
          const r = await selfHealU15Backfill()
          if (!('skipped' in r && r.skipped === 'ready')) {
            console.log(`[u15-backfill] self-heal: ${JSON.stringify(r)}`)
          }
        } catch (e) {
          console.warn(`[u15-backfill] self-heal failed: ${e instanceof Error ? e.message : 'unknown'}`)
        }
      }

      for (const provider of ['bat', 'bwf'] as const) {
        const cfg = PROVIDER_CONFIG[provider]
        const tick = async () => {
          if (!amLeader) return
          const cached = await readRankingCache(provider)
          const cacheAgeMs = cached ? Date.now() - new Date(cached.scrapedAt).getTime() : null
          const action = decideTick({ clock: getBangkokClock(), schedule: cfg.pollSchedule, cacheAgeMs })
          if (action !== 'skip') await peekAndMaybeRefresh(provider)
          // Self-heal runs every tick regardless of the poll window — the cohort
          // can fall behind mid-week (a new publication, a restart-killed sweep)
          // outside the Tuesday poll window.
          if (provider === 'bat') await selfHealBat()
        }
        setTimeout(async () => {
          if (!(await waitForLeadership())) return
          const cached = await readRankingCache(provider)
          const cacheAgeMs = cached ? Date.now() - new Date(cached.scrapedAt).getTime() : null
          const action = decideBootKick({ clock: getBangkokClock(), schedule: cfg.pollSchedule, cacheAgeMs })
          if (action === 'peek-and-maybe-refresh') {
            const ageHrs = cacheAgeMs === null ? 'no-cache' : `${(cacheAgeMs / 3_600_000).toFixed(1)}h`
            console.log(`[ranking/${provider}/poll] boot kick (cacheAge=${ageHrs})`)
            await peekAndMaybeRefresh(provider)
          }
          if (provider === 'bat') await selfHealBat()
        }, 45_000)
        setInterval(tick, 30 * 60 * 1000)
      }
    }
  }
}
