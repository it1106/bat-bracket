'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { LiveScoreClient, type CourtLive, type LiveIdField, type State } from './live-score'
import { track } from './analytics'
import { isLiveScoreAbsent, noteLiveScoreAbsent } from './liveScoreAbsent'

/**
 * How long a completed scoreline is kept after its court has been recycled.
 * Just past the BWF day-schedule memo TTL (5 min), so in the normal case the
 * schedule refetch replaces the held score well before this expires and the
 * ceiling is only a backstop. See
 * docs/superpowers/specs/2026-12-09-bwf-live-scores-design.md §3.
 */
export const HELD_FINAL_TTL_MS = 6 * 60_000

export interface LiveScoreView {
  /** Courts the feed says are in play right now, keyed by normalized court name. */
  courts: Map<string, CourtLive>
  /**
   * Completed scorelines being held after their court was reassigned, keyed by
   * matchId. Always empty unless `holdFinals` is on.
   *
   * These must NOT be merged into `courts` for consumers that treat a court's
   * appearance or disappearance as an event — the completion-refetch effect in
   * app/page.tsx would fire a spurious fresh=1, and computePlayingOrder would
   * rank a finished match as still on court.
   */
  finals: Map<number, CourtLive>
}

export interface LiveScoreOptions {
  /** Which id space to read out of the feed. BWF needs 'memid'. */
  idField?: LiveIdField
  /** Hold completed scorelines after the court is recycled. BWF only. */
  holdFinals?: boolean
}

const EMPTY_FINALS: Map<number, CourtLive> = new Map()

export function useLiveScore(
  tournamentId: string | null,
  gateOpen: boolean,
  opts?: LiveScoreOptions,
): LiveScoreView {
  // Read the options into primitives: callers pass an inline object literal, so
  // depending on `opts` itself would re-run the effect — and reconnect the
  // socket — on every render.
  const idField: LiveIdField = opts?.idField ?? 'id'
  const holdFinals = opts?.holdFinals ?? false

  const [courts, setCourts] = useState<Map<string, CourtLive>>(() => new Map())
  const [finals, setFinals] = useState<Map<number, CourtLive>>(() => new Map())
  const clientRef = useRef<LiveScoreClient | null>(null)
  // When each held final was first seen completed. Kept out of CourtLive so the
  // public type stays the feed's shape; the clock must start at completion, not
  // restart on every push that repeats the same finished court.
  const heldAtRef = useRef<Map<number, number>>(new Map())

  useEffect(() => {
    if (!tournamentId || !gateOpen) {
      clientRef.current?.disconnect()
      clientRef.current = null
      setCourts(new Map())
      setFinals(new Map())
      heldAtRef.current = new Map()
      return
    }
    let hiddenTimer: ReturnType<typeof setTimeout> | null = null
    // Per-connection state so each reconnect cycle re-emits the
    // "first time we hit active" signal as a fresh live_view_active.
    let prevState: State | null = null

    const start = () => {
      if (clientRef.current) return
      if (isLiveScoreAbsent(tournamentId)) return
      const client = new LiveScoreClient()
      clientRef.current = client
      prevState = null
      client.on('state', (state) => {
        if (state === prevState) return
        track('signalr_state_changed', {
          tournament_id: tournamentId,
          from: prevState ?? 'init',
          to: state,
        })
        if (state === 'active' && prevState !== 'active') {
          track('live_view_active', { tournament_id: tournamentId })
        }
        // Joined the scoreboard and no court came: the tournament has no
        // live scoring. A failure before joining says nothing about it.
        if (state === 'disabled' && prevState === 'subscribed') noteLiveScoreAbsent(tournamentId)
        prevState = state
      })
      client.on('scoreboard', (incoming) => {
        const next = new Map<string, CourtLive>()
        for (const c of incoming) next.set(c.courtKey, c)
        setCourts(next)

        if (!holdFinals) return

        // A finished court keeps being pushed with W non-zero for ~30-50 s
        // before it is reassigned, so only the first sighting starts the clock.
        const now = Date.now()
        const heldAt = heldAtRef.current
        for (const c of incoming) {
          if (c.winner === 0 || c.setScores.length === 0) continue
          if (!heldAt.has(c.matchId)) heldAt.set(c.matchId, now)
        }

        // Evict: expired, or the same match is live again (a correction
        // upstream, or the court coming back before reassignment).
        const liveMatchIds = new Set(
          incoming.filter((c) => c.winner === 0).map((c) => c.matchId),
        )
        for (const matchId of Array.from(heldAt.keys())) {
          const at = heldAt.get(matchId)!
          if (now - at > HELD_FINAL_TTL_MS || liveMatchIds.has(matchId)) {
            heldAt.delete(matchId)
          }
        }

        setFinals((prev) => {
          const held = new Map<number, CourtLive>()
          for (const matchId of Array.from(heldAt.keys())) {
            // Prefer this push's copy of the finished court; fall back to what
            // we already held once the court has been reassigned and the
            // finished match is no longer in the payload at all.
            const fresh = incoming.find((c) => c.matchId === matchId && c.winner !== 0)
            const kept = fresh ?? prev.get(matchId)
            if (kept) held.set(matchId, { ...kept, heldFinal: true })
          }
          return held
        })
      })
      client.connect(tournamentId, idField)
    }
    const stop = () => {
      clientRef.current?.disconnect()
      clientRef.current = null
    }
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hiddenTimer = setTimeout(() => { stop() }, 60000)
      } else {
        if (hiddenTimer) { clearTimeout(hiddenTimer); hiddenTimer = null }
        // Mobile OSes silently suspend background WebSockets; the JS client
        // often thinks it's still connected after a short tab switch.
        // Force a fresh handshake on every return to foreground.
        stop()
        start()
      }
    }

    start()
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      if (hiddenTimer) clearTimeout(hiddenTimer)
      stop()
    }
  }, [tournamentId, gateOpen, idField, holdFinals])

  return useMemo(
    () => ({ courts, finals: holdFinals ? finals : EMPTY_FINALS }),
    [courts, finals, holdFinals],
  )
}
