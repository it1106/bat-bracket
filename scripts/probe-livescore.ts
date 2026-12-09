/**
 * Probe the TournamentSoftware live-score SignalR feed for one tournament.
 *
 *   npx tsx scripts/probe-livescore.ts <tournamentCode> [minutes]
 *
 * Both BAT and BWF tournaments live on the same hub — a BWF tournamentCode is a
 * TournamentSoftware GUID — so this answers "what does the feed actually send
 * for this event?" without going near bwfbadminton.com. It makes no request to
 * either provider's own site and reads nothing from the app's cache.
 *
 * Why this exists: the shapes the BWF live-score work depends on (which id
 * fields doubles populate, what happens to a court when its match finishes)
 * could only be settled by watching a live event. See
 * docs/superpowers/specs/2026-12-09-bwf-live-scores-design.md §1 and §3.
 *
 * Two traps this script is written to avoid:
 *
 *  1. Judge "did we get data?" on the presence of `CS`, never on a message
 *     arriving. The hub sends connection frames (`{"C":…}`, `{"G":…}`) and
 *     heartbeats regardless, and an empty join answers `{"I":"0"}` with no
 *     `CS` at all. Counting any message as data made three empty BAT joins
 *     look like successes.
 *  2. Do not truncate frames. An earlier probe capped output per frame and
 *     lost the one doubles court it had captured.
 */

const UPSTREAM = 'https://livescore.tournamentsoftware.com'
const WS_HOST = 'wss://livescore.tournamentsoftware.com'
const HUB = 'scoreboardHub'
const CLIENT_PROTOCOL = '1.5'
const CONNECTION_DATA = JSON.stringify([{ name: HUB }])
// Same client id the browser bundle sends; the hub rejects the handshake without one.
const VCLIENT_ID = 'NYrnY8LtCyasfDWQHf9KFBsdfgCwjpvWQ4JHTNtJg'

interface RawTeam {
  P1ID?: number; P2ID?: number; P3ID?: number
  P1MEMID?: string | null; P2MEMID?: string | null; P3MEMID?: string | null
  P1N?: string | null; P2N?: string | null; P3N?: string | null
}
interface RawCourt {
  CID?: number; N?: string; MID?: number; E?: string; R?: string
  W?: 0 | 1 | 2; D?: number
  T1?: RawTeam; T2?: RawTeam
  SCS?: { W: 0 | 1 | 2; T1: number; T2: number }[]
  LSC?: unknown
}

const code = process.argv[2]
const minutes = Number(process.argv[3] ?? 10)
if (!code) {
  console.error('usage: npx tsx scripts/probe-livescore.ts <tournamentCode> [minutes]')
  process.exit(2)
}

const qs = (o: Record<string, string>) => new URLSearchParams(o).toString()
const stamp = () => new Date().toISOString().slice(11, 19)

/** Last seen state per court, to report transitions rather than every push. */
const prev = new Map<number, { mid: number; w: number; sig: string }>()
const doublesSeen = new Set<number>()
let scoreboardFrames = 0

function sides(t: RawTeam | undefined): string {
  const slot = (n: 1 | 2 | 3) =>
    `ID:${t?.[`P${n}ID` as const] ?? 0}/MEM:${JSON.stringify(t?.[`P${n}MEMID` as const] ?? null)}`
  return `[${slot(1)} | ${slot(2)} | ${slot(3)}]`
}

function handle(payload: unknown, tag: string): void {
  const cs = (payload as { CS?: unknown } | null)?.CS
  if (!Array.isArray(cs)) return // connection frame or empty join — not data
  scoreboardFrames++
  const now = stamp()
  const present = new Set<number>()

  for (const c of cs as RawCourt[]) {
    const cid = c.CID ?? -1
    present.add(cid)
    const sets = (c.SCS ?? []).map((s) => `${s.T1}-${s.T2}(W${s.W})`).join(' ')
    const sig = `${c.MID}|${c.W}|${sets}`
    const isDoubles = (c.T1?.P2ID ?? 0) > 0 || (c.T1?.P2MEMID ?? '') !== ''
    const before = prev.get(cid)

    if (!before) {
      console.log(
        `[${now}] ${tag} NEW CID${cid} "${c.N}" E=${c.E} MID=${c.MID} R=${c.R}` +
        ` W=${c.W} doubles=${isDoubles} sets=[${sets}] LSC=${JSON.stringify(c.LSC)}`,
      )
      console.log(`          T1 ${sides(c.T1)}`)
      console.log(`          T2 ${sides(c.T2)}`)
    } else if (before.sig !== sig) {
      console.log(`[${now}] ${tag} CHG CID${cid} "${c.N}" MID ${before.mid}->${c.MID} W ${before.w}->${c.W} sets=[${sets}]`)
      if (before.w === 0 && (c.W ?? 0) !== 0) {
        console.log(`   *** COMPLETED: CID${cid} MID=${c.MID} W=${c.W} — still in CS, sets intact`)
      }
      if (before.mid !== c.MID) {
        console.log(`   *** MID CHANGED: CID${cid} ${before.mid} -> ${c.MID} (previous W was ${before.w})`)
      }
    }

    // Dump a doubles court whole the first time one appears: both id spaces
    // populated per player is the shape the BWF join depends on.
    if (isDoubles && !doublesSeen.has(cid)) {
      doublesSeen.add(cid)
      console.log(`=== DOUBLES COURT CID${cid} "${c.N}" E=${c.E} MID=${c.MID} ===`)
      console.log(JSON.stringify(c, null, 1))
    }

    prev.set(cid, { mid: c.MID ?? 0, w: c.W ?? 0, sig })
  }

  for (const cid of Array.from(prev.keys())) {
    if (!present.has(cid)) {
      const gone = prev.get(cid)!
      console.log(`[${now}] ${tag} *** COURT GONE: CID${cid} (last MID=${gone.mid} W=${gone.w})`)
      prev.delete(cid)
    }
  }
}

async function main(): Promise<void> {
  const negotiate = await fetch(`${UPSTREAM}/signalr/negotiate?` + qs({
    clientProtocol: CLIENT_PROTOCOL,
    connectionData: CONNECTION_DATA,
    VClientID: VCLIENT_ID,
    _: String(Date.now()),
  }))
  console.log(`negotiate: HTTP ${negotiate.status}`)
  if (!negotiate.ok) process.exit(1)
  const { ConnectionToken } = await negotiate.json() as { ConnectionToken?: string }
  if (!ConnectionToken) {
    console.error('no ConnectionToken in negotiate response')
    process.exit(1)
  }

  const ws = new WebSocket(`${WS_HOST}/signalr/connect?` + qs({
    transport: 'webSockets',
    clientProtocol: CLIENT_PROTOCOL,
    connectionToken: ConnectionToken,
    connectionData: CONNECTION_DATA,
    VClientID: VCLIENT_ID,
    tid: String(Math.floor(Math.random() * 10)),
  }))

  ws.onopen = async () => {
    await fetch(`${UPSTREAM}/signalr/start?` + qs({
      transport: 'webSockets',
      clientProtocol: CLIENT_PROTOCOL,
      connectionToken: ConnectionToken,
      connectionData: CONNECTION_DATA,
      VClientID: VCLIENT_ID,
      _: String(Date.now()),
    })).catch(() => { /* the hub pushes anyway */ })
    ws.send(JSON.stringify({ H: HUB, M: 'joinScoreboardNew', A: [code], I: 0 }))
    console.log(`joined ${code}, watching for ${minutes} min`)
  }

  ws.onmessage = (e: MessageEvent) => {
    let msg: unknown
    try { msg = JSON.parse(e.data as string) } catch { return }
    const m = msg as { R?: unknown; M?: unknown }
    if (m.R) handle(m.R, 'JOIN')
    if (Array.isArray(m.M)) {
      for (const inv of m.M as Array<{ M?: string; A?: unknown[] }>) {
        if (inv.M === 'sendScoreboard') handle(Array.isArray(inv.A) ? inv.A[0] : null, 'PUSH')
      }
    }
  }

  ws.onclose = () => console.log('socket closed')

  setTimeout(() => {
    console.log(
      `--- done: ${scoreboardFrames} scoreboard frames` +
      `, ${doublesSeen.size} doubles court(s)` +
      (scoreboardFrames === 0 ? ' — NO CS received: this tournament has no live scoring right now' : ''),
    )
    process.exit(0)
  }, minutes * 60_000)
}

void main()
