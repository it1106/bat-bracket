import type { MatchEntry } from './types'

export interface CourtLive {
  courtKey: string
  courtName: string
  matchId: number
  event: string
  playerIds: string[]
  setScores: { t1: number; t2: number; winner: 0 | 1 | 2 }[]
  current: { gameNo: number; setNo: number; t1: number; t2: number } | null
  serving: 0 | 1 | 2
  winner: 0 | 1 | 2
  team1Points: number
  team2Points: number
  durationSec: number
  /**
   * Set only on a completed scoreline being held client-side after its court
   * was recycled to the next match (see useLiveScore). Never set on a court
   * that is genuinely in play, so renderers can show the final score without
   * the live styling. Absent on everything the feed itself produces.
   */
  heldFinal?: true
}

export function normalizeCourtName(name: string): string {
  // Upstream SignalR feed uses bare identifiers like "1" / "2" / "A".
  // The schedule scrape stores the same courts as "Court - 1", "Court A", etc.
  // Strip non-alphanumerics and the leading "court" prefix so both sides collapse
  // to the same canonical form.
  const stripped = name.toLowerCase().replace(/[^a-z0-9]+/g, '')
  return stripped.replace(/^court/, '')
}

function eventMatches(draw: string, event: string): boolean {
  // Tolerate either side missing — some tournaments don't surface an event code.
  if (!draw || !event) return true
  return draw.trim().toLowerCase() === event.trim().toLowerCase()
}

/**
 * Optional observer for why a court was or was not joined.
 *
 * Only ever passed on the BWF path, so BAT does not execute any of it — the
 * reporting below is skipped entirely when this is absent, which is the default
 * for every existing caller.
 *
 * It exists because both failure modes of the event guard are silent. A draw
 * code that differs on the two sides refuses the court and the match simply
 * shows nothing; a draw code that is *blank* on either side switches the guard
 * off and leaves the join resting on player id alone, which is the one way this
 * feature could show a wrong score. See the spec's §2.
 */
export interface LiveJoinDiag {
  /** Player ids overlapped, but the draw and event codes differed. */
  onEventRejected?(info: { matchId: number; draw: string; event: string; courtName: string }): void
  /** Joined with the event guard effectively off, because one side was blank. */
  onBlankEvent?(info: { matchId: number; draw: string; event: string; courtName: string }): void
}

/**
 * Pure observation: reports what the guards did without influencing them.
 * Runs before the real logic below so it cannot change the outcome.
 */
function reportJoin(
  m: MatchEntry,
  map: Map<string, CourtLive>,
  schedIds: Set<string>,
  diag: LiveJoinDiag,
): void {
  map.forEach((live) => {
    if (!live.playerIds.some((id) => id && schedIds.has(id))) return
    const info = {
      matchId: live.matchId,
      draw: m.draw,
      event: live.event,
      courtName: live.courtName,
    }
    if (!m.draw || !live.event) diag.onBlankEvent?.(info)
    else if (!eventMatches(m.draw, live.event)) diag.onEventRejected?.(info)
  })
}

/**
 * Whether a court belongs to a given schedule row.
 *
 * A court in play joins on player-id overlap, because the schedule's player ids
 * are often partial (a missing id, a "Bye", a name the scrape could not resolve)
 * and the draw guard already rules out cross-event collisions.
 *
 * A held final is different: it is a result, and a result belongs to exactly one
 * fixture. The winner carries the same player ids into their next round, whose
 * row is still unplayed (`winner: null`) and shares the draw code, so overlap
 * alone would put the finished scoreline on a match that has not started -- the
 * spec's anti-goal. Require the row's players to be exactly the ones who played
 * it. If the scrape's ids for that row are partial the hold is simply dropped,
 * which shows no score rather than the wrong one.
 */
function courtJoinsRow(live: CourtLive, schedIds: Set<string>): boolean {
  const courtIds = new Set(live.playerIds.filter((id) => id))
  let overlaps = false
  courtIds.forEach((id) => { if (schedIds.has(id)) overlaps = true })
  if (!overlaps) return false
  if (!live.heldFinal) return true
  if (courtIds.size !== schedIds.size) return false
  let all = true
  courtIds.forEach((id) => { if (!schedIds.has(id)) all = false })
  return all
}

export function matchLiveCourt(
  m: MatchEntry,
  map: Map<string, CourtLive>,
  diag?: LiveJoinDiag,
): CourtLive | null {
  // No nowPlaying gate: SignalR is the source of truth for what's actually live,
  // so a stale scrape can be rescued by the live feed. The draw/event join below
  // prevents cross-event collisions (e.g. a player's completed singles match
  // matching against their currently-live doubles court on player ID alone).
  // A completed match still carries the player IDs that won it, so without
  // this guard the same player's later-round live match would falsely pair
  // with their already-finished earlier round (same draw code, overlapping IDs).
  if (m.winner !== null) return null
  const schedIds = new Set(
    [...m.team1, ...m.team2].map((p) => p.playerId).filter(Boolean),
  )
  if (schedIds.size === 0) return null

  if (diag) reportJoin(m, map, schedIds, diag)

  if (m.court) {
    const key = normalizeCourtName(m.court)
    if (key) {
      const live = map.get(key)
      if (live && courtJoinsRow(live, schedIds) && eventMatches(m.draw, live.event)) {
        return live
      }
    }
  }

  // Fallback: the schedule often reports `court = "Now playing"` for active
  // matches instead of a real court number. Scan all live records.
  const liveValues = Array.from(map.values())
  for (const live of liveValues) {
    if (courtJoinsRow(live, schedIds) && eventMatches(m.draw, live.event)) {
      return live
    }
  }
  return null
}

/**
 * Key prefix for a held final inside a merged view. It contains a colon, which
 * normalizeCourtName strips, so no real court name can ever normalize to one of
 * these keys — a held final is therefore unreachable by matchLiveCourt's court
 * fast path and can only be found by its player-id fallback scan, which still
 * applies the event guard.
 */
const HELD_KEY_PREFIX = 'held:'

/**
 * One map for rendering: live courts plus any held finals.
 *
 * Only for consumers that read a scoreline. Anything that treats a court's
 * appearance or disappearance as an event must use `courts` alone — see
 * LiveScoreView in lib/useLiveScore.ts for why.
 */
export function mergeLiveView(view: {
  courts: Map<string, CourtLive>
  finals: Map<number, CourtLive>
}): Map<string, CourtLive> {
  if (view.finals.size === 0) return view.courts
  const merged = new Map(view.courts)
  view.finals.forEach((court, matchId) => {
    merged.set(`${HELD_KEY_PREFIX}${matchId}`, court)
  })
  return merged
}

interface RawTeam {
  P?: number
  P1ID?: number; P2ID?: number; P3ID?: number
  // BWF's own member ids, which are what the BWF day-schedule scrape stores as
  // MatchPlayer.playerId. P*ID is TournamentSoftware's internal per-tournament
  // id and belongs to a different space entirely. Observed empty forms:
  // a singles slot sends "" with P*ID 0, the unused third slot sends null.
  P1MEMID?: string | null; P2MEMID?: string | null; P3MEMID?: string | null
}
interface RawCourt {
  N?: string; MID?: number; D?: number; W?: 0 | 1 | 2
  E?: string
  T1?: RawTeam; T2?: RawTeam
  SCS?: { W: 0 | 1 | 2; T1: number; T2: number }[]
  LSC?: { GMNO: number; STNO: number; T1: number; T2: number } | null
}

/**
 * Which id space to read out of the feed. BAT's schedule scrape stores
 * TournamentSoftware ids, so it reads `P*ID`; BWF's stores BWF member ids, so
 * it reads `P*MEMID`. Never read both: `P*ID` values sit in the 3000s and BWF
 * member ids share that range, so a union lets a BWF player's member id match
 * some other court's `P*ID` in the same event and join the wrong match.
 */
export type LiveIdField = 'id' | 'memid'

function teamIds(t: RawTeam | undefined, idField: LiveIdField = 'id'): string[] {
  if (!t) return []
  if (idField === 'memid') {
    // Filter before coercion: String(null) would put the literal "null" into
    // playerIds, where it could match another "null" and join two unrelated
    // matches.
    return [t.P1MEMID, t.P2MEMID, t.P3MEMID]
      .filter((id): id is string => typeof id === 'string' && id.trim() !== '')
  }
  return [t.P1ID, t.P2ID, t.P3ID]
    .filter((id): id is number => typeof id === 'number' && id > 0)
    .map(String)
}

// /signalr/negotiate, /signalr/start, /signalr/abort are blocked by CORS
// when called directly from the browser, so route them through our own
// Next.js API proxy. The WebSocket itself does not need a proxy — browsers
// allow cross-origin WebSocket handshakes.
const HUB_HTTP_BASE = '/api/livescore'
const WS_HOST = 'wss://livescore.tournamentsoftware.com'
const HUB_NAME = 'scoreboardHub'
const CLIENT_PROTOCOL = '1.5'
const CONNECTION_DATA = JSON.stringify([{ name: HUB_NAME }])
const VCLIENT_ID = 'NYrnY8LtCyasfDWQHf9KFBsdfgCwjpvWQ4JHTNtJg'

export type State =
  | 'idle' | 'negotiating' | 'subscribed' | 'active'
  | 'reconnecting' | 'disabled'

type Events = {
  scoreboard: (courts: CourtLive[]) => void
  state: (state: State) => void
}

export class LiveScoreClient {
  private listeners: { [K in keyof Events]: Events[K][] } = { scoreboard: [], state: [] }
  private tournamentId: string | null = null
  private idField: LiveIdField = 'id'
  private state: State = 'idle'
  private ws: WebSocket | null = null
  private connectionToken: string | null = null
  private lastMsgAt = 0
  private subscribeTimer: ReturnType<typeof setTimeout> | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private watchdogTimer: ReturnType<typeof setInterval> | null = null
  private reconnectAttempts = 0
  private sawCourts = false

  on<K extends keyof Events>(ev: K, cb: Events[K]) {
    this.listeners[ev].push(cb)
  }

  connect(tournamentId: string, idField: LiveIdField = 'id') {
    this.tournamentId = tournamentId
    this.idField = idField
    this.setState('negotiating')
    void this.doNegotiate()
  }

  disconnect() {
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null }
    this.clearSubscribeTimer()
    this.stopWatchdog()
    this.tournamentId = null
    this.sawCourts = false
    this.reconnectAttempts = 0
    this.closeSocket()
    this.setState('idle')
  }

  private emit<K extends keyof Events>(ev: K, ...args: Parameters<Events[K]>) {
    for (const cb of this.listeners[ev]) (cb as (...a: unknown[]) => void)(...args)
  }

  private setState(s: State) {
    this.state = s
    this.emit('state', s)
    if (s === 'subscribed') {
      this.clearSubscribeTimer()
      this.subscribeTimer = setTimeout(() => {
        if (this.state === 'subscribed' && !this.sawCourts) {
          this.setState('disabled')
          this.closeSocket()
        }
      }, 8000)
    }
    if (s === 'active' || s === 'disabled' || s === 'idle' || s === 'reconnecting') {
      this.clearSubscribeTimer()
    }
    if (s === 'active') {
      this.reconnectAttempts = 0
    }
  }

  private clearSubscribeTimer() {
    if (this.subscribeTimer) { clearTimeout(this.subscribeTimer); this.subscribeTimer = null }
  }

  // Detects silently-dead sockets (OS suspend, network flap) where onclose
  // never fired. Server sends heartbeats every ~10s, so 45s of total silence
  // is a strong signal the connection is gone.
  private startWatchdog() {
    this.stopWatchdog()
    this.lastMsgAt = Date.now()
    this.watchdogTimer = setInterval(() => {
      if (this.state !== 'subscribed' && this.state !== 'active') return
      if (Date.now() - this.lastMsgAt > 45000) {
        this.stopWatchdog()
        this.closeSocket() // triggers onWsClose → normal reconnect path
      }
    }, 15000)
  }

  private stopWatchdog() {
    if (this.watchdogTimer) { clearInterval(this.watchdogTimer); this.watchdogTimer = null }
  }

  private closeSocket() {
    if (this.ws) {
      try { this.ws.close() } catch { /* ignore */ }
      this.ws = null
    }
  }

  private async doNegotiate() {
    const qs = new URLSearchParams({
      clientProtocol: CLIENT_PROTOCOL,
      connectionData: CONNECTION_DATA,
      VClientID: VCLIENT_ID,
      _: String(Date.now()),
    })
    const url = `${HUB_HTTP_BASE}/negotiate?${qs}`
    let res: Response
    try {
      res = await fetch(url)
    } catch {
      this.setState('reconnecting')
      return
    }
    if (res.status >= 400 && res.status < 500) {
      this.setState('disabled')
      return
    }
    if (!res.ok) {
      this.setState('reconnecting')
      return
    }
    const data = await res.json() as { ConnectionToken?: string }
    if (!data.ConnectionToken) {
      this.setState('disabled')
      return
    }
    this.connectionToken = data.ConnectionToken
    this.openSocket()
  }

  private openSocket() {
    const qs = new URLSearchParams({
      transport: 'webSockets',
      clientProtocol: CLIENT_PROTOCOL,
      connectionToken: this.connectionToken!,
      connectionData: CONNECTION_DATA,
      VClientID: VCLIENT_ID,
      tid: String(Math.floor(Math.random() * 10)),
    })
    const url = `${WS_HOST}/signalr/connect?${qs}`
    this.ws = new WebSocket(url)
    this.ws.onopen = () => void this.onWsOpen()
    this.ws.onmessage = (e) => this.onWsMessage(e)
    this.ws.onclose = () => this.onWsClose()
    this.ws.onerror = () => { /* surfaced via onclose */ }
  }

  private async onWsOpen() {
    const qs = new URLSearchParams({
      transport: 'webSockets',
      clientProtocol: CLIENT_PROTOCOL,
      connectionToken: this.connectionToken!,
      connectionData: CONNECTION_DATA,
      VClientID: VCLIENT_ID,
      _: String(Date.now()),
    })
    try { await fetch(`${HUB_HTTP_BASE}/start?${qs}`) } catch { /* proceed */ }
    this.ws?.send(JSON.stringify({
      H: HUB_NAME, M: 'joinScoreboardNew', A: [this.tournamentId], I: 0,
    }))
    this.setState('subscribed')
    this.startWatchdog()
  }

  private onWsMessage(e: MessageEvent) {
    let msg: unknown
    try { msg = JSON.parse(e.data as string) } catch { return }
    if (!msg || typeof msg !== 'object') return
    this.lastMsgAt = Date.now()
    const m = msg as { M?: unknown; R?: unknown }
    const hubLower = HUB_NAME.toLowerCase()

    // Response to our joinScoreboardNew RPC carries the initial snapshot in `R`.
    if (m.R && typeof m.R === 'object') {
      const courts = normalizePayload(m.R, this.idField)
      if (courts.length > 0) {
        this.sawCourts = true
        if (this.state !== 'active') this.setState('active')
      }
      this.emit('scoreboard', courts)
    }

    // Server pushes arrive in the M array.
    if (!Array.isArray(m.M)) return
    for (const inv of m.M as Array<{ H?: string; M?: string; A?: unknown[] }>) {
      if (inv.M === 'heartbeat') {
        continue
      }
      if ((inv.H ?? '').toLowerCase() === hubLower && inv.M === 'sendScoreboard') {
        const payload = Array.isArray(inv.A) ? inv.A[0] : null
        const courts = normalizePayload(payload, this.idField)
        if (courts.length > 0) {
          this.sawCourts = true
          if (this.state !== 'active') this.setState('active')
        }
        this.emit('scoreboard', courts)
      }
    }
  }

  private onWsClose() {
    this.ws = null
    this.stopWatchdog()
    if (this.state === 'disabled' || this.state === 'idle') return
    if (this.reconnectAttempts >= 5) {
      this.setState('disabled')
      return
    }
    const delays = [1000, 2000, 4000, 8000, 15000]
    const delay = delays[Math.min(this.reconnectAttempts, delays.length - 1)]
    this.reconnectAttempts++
    this.setState('reconnecting')
    this.reconnectTimer = setTimeout(() => {
      if (!this.tournamentId) return
      this.setState('negotiating')
      void this.doNegotiate()
    }, delay)
  }
}

export function normalizePayload(raw: unknown, idField: LiveIdField = 'id'): CourtLive[] {
  if (!raw || typeof raw !== 'object') return []
  const cs = (raw as { CS?: unknown }).CS
  if (!Array.isArray(cs)) return []
  const out: CourtLive[] = []
  for (const item of cs as RawCourt[]) {
    if (!item || typeof item !== 'object') continue
    const mid = typeof item.MID === 'number' ? item.MID : 0
    if (mid <= 0) continue
    const name = typeof item.N === 'string' ? item.N : ''
    const setScores = Array.isArray(item.SCS)
      ? item.SCS.map((s) => ({ t1: s.T1, t2: s.T2, winner: s.W }))
      : []
    const current = item.LSC
      ? { gameNo: item.LSC.GMNO, setNo: item.LSC.STNO, t1: item.LSC.T1, t2: item.LSC.T2 }
      : null
    out.push({
      courtKey: normalizeCourtName(name),
      courtName: name,
      matchId: mid,
      event: typeof item.E === 'string' ? item.E : '',
      playerIds: [...teamIds(item.T1, idField), ...teamIds(item.T2, idField)],
      setScores,
      current,
      serving: 0,
      winner: (item.W ?? 0) as 0 | 1 | 2,
      team1Points: item.T1?.P ?? 0,
      team2Points: item.T2?.P ?? 0,
      durationSec: item.D ?? 0,
    })
  }
  return out
}
