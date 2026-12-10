// Ranking answers for the batmatch-db MCP server: current BAT / BWF ranking
// boards, a player's place and contributing results, and what the 52-week
// rolling window will take off — when, how much, and where that leaves the
// player against the rest of the board.
//
// Reads the app's own caches (.cache/players): the weekly board snapshots
// (lib/ranking/cache) and the per-player ranking detail (lib/ranking/
// player-cache). A player asked about whose detail is missing or out of date
// is fetched through the running app's /api/players/ranking-detail, so the
// app's caching, de-duplication and upstream rate limits still apply.
//
// Runtime imports stay relative and @/-free: over SSH the server starts in
// /root, where tsx cannot resolve the app's path aliases.
import path from 'path'
import { readRankingCache, readRankingCacheAt, __setRankingCacheRootForTesting } from '../../lib/ranking/cache'
import { readRankingPlayerDetail, __setRankingPlayerCacheRootForTesting } from '../../lib/ranking/player-cache'
import { expiryDateForWeek, weekSortKey, TOP_N } from '../../lib/ranking/player-view'
import { samePartner } from '../../lib/ranking/partner-name'
import { publishDateForSeries } from '../../lib/ranking/series'
import { aliasHits } from '../../lib/searchAliasExpand'
import type {
  Ranking, RankingEntry, RankingEvent, RankingPlayer, RankingPlayerDetail, RankingPlayerTournament,
} from '../../lib/types'

type Provider = 'bat' | 'bwf'
const PROVIDERS: Provider[] = ['bat', 'bwf']
const DAY = 86_400_000
/** Default horizon for the deduction schedule when no as_of is given. */
const DEFAULT_HORIZON_DAYS = 365

/** Point the ranking caches at a `.cache/players` directory. */
export function setRankingDir(dir: string): void {
  __setRankingCacheRootForTesting(dir)
  __setRankingPlayerCacheRootForTesting(path.join(dir, 'ranking-detail'))
}

// ── Categories ──────────────────────────────────────────────────────────────

/** A comparable key for a ranking category, whatever spelling it comes in:
 *  BAT boards ("U15 Boys singles", "Men's Singles"), BWF boards and markers
 *  ("Boy's singles U15", "Girls's doubles U13"), event codes ("U15_MS") and
 *  the draw labels people use ("BS U15", "GD U13", "XD U17", "MS"). */
export function categoryKey(raw: string): string | null {
  const s = raw.trim().toUpperCase().replace(/’/g, "'")
  const age = s.match(/U\s?(\d{1,2})(?!\d)/)?.[1]
  const ageKey = age ? `U${age}` : 'OPEN'
  // Spelled out
  const mixed = /MIXED/.test(s)
  const doubles = /DOUBLES?/.test(s)
  const singles = /SINGLES?/.test(s)
  if (mixed || doubles || singles) {
    const kind = mixed ? 'x' : singles ? 's' : 'd'
    if (mixed) return `${ageKey}|x|d`
    const gender = /GIRL|WOMEN|WOMAN|LADIES/.test(s) ? 'w' : /BOY|MEN|MAN\b/.test(s) ? 'm' : null
    return gender ? `${ageKey}|${gender}|${kind}` : null
  }
  // Codes: BS GS BD GD XD MS WS MD WD MXD, optionally U15_MS / MS U15 / U15 MS
  const code = s.replace(/U\s?\d{1,2}/, ' ').replace(/[_\-]/g, ' ').trim().split(/\s+/).find(Boolean)
  if (!code) return null
  if (code === 'XD' || code === 'MXD' || code === 'MX') return `${ageKey}|x|d`
  const m = code.match(/^([BGMW])([SD])$/)
  if (!m) return null
  const gender = m[1] === 'B' || m[1] === 'M' ? 'm' : 'w'
  return `${ageKey}|${gender}|${m[2].toLowerCase()}`
}

/** BAT-style short label for a key: "BS U15", "XD U13", "MS". */
export function categoryLabel(key: string): string {
  const [age, g, k] = key.split('|')
  const code = g === 'x' ? 'XD' : `${age === 'OPEN' ? (g === 'm' ? 'M' : 'W') : (g === 'm' ? 'B' : 'G')}${k.toUpperCase()}`
  return age === 'OPEN' ? code : `${code} ${age}`
}

// ── Dates ───────────────────────────────────────────────────────────────────

const isoDay = (d: Date) => d.toISOString().slice(0, 10)

/** Publication date of a snapshot ("8/12/2569" BAT, "08/12/2026" BWF). */
export function publishDateIso(publishDate: string, provider: Provider): string | null {
  const m = publishDate.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
  if (!m) return null
  let year = parseInt(m[3], 10)
  if (provider === 'bat' && year > 2400) year -= 543
  const month = Number(m[2]), day = Number(m[1])
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? isoDay(date) : null
}

/** The first publication that no longer counts a result from ISO week `week`
 *  (52-week window, weekly publication). */
export function dropsOn(week: string): string | null {
  const d = expiryDateForWeek(week)
  return d ? isoDay(d) : null
}

// ── Contributions ───────────────────────────────────────────────────────────

export interface Contribution {
  tournament: string
  tournamentId: string | null
  /** The draw the result came from, e.g. "BS U15". */
  playedIn: string
  week: string
  credit: number
  /** First publication without it; null when the week is unreadable. */
  dropsOn: string | null
  /** False for a result the provider lists as counting toward no ranking: it
   *  is outside the best 10 today but moves in when a counted result drops. */
  listedAsCounting: boolean
}

function targets(row: RankingPlayerTournament): Array<{ eventName: string; credit: number }> {
  if (row.countsTowardRankingsParsed && row.countsTowardRankingsParsed.length > 0) return row.countsTowardRankingsParsed
  return row.countsTowardRankings.map((s) => {
    const m = s.match(/^(.+?)\s*\(([\d.]+)\)\s*$/)
    return m ? { eventName: m[1].trim(), credit: parseFloat(m[2]) } : { eventName: s, credit: row.points }
  })
}

/** The rows of a player's detail that count toward one ranking category —
 *  and, for doubles, toward one pairing (`partner`) — one per tournament,
 *  keeping the best credit.
 *
 *  The provider marks only the results a ranking uses today (the best 10).
 *  A result outside them carries no marker ("not counting toward any
 *  ranking") yet still moves in when a counted one drops, so an unmarked row
 *  played in this very category counts as a reserve at its full points. */
export function contributionsFor(detail: RankingPlayerDetail, key: string, partner?: string): Contribution[] {
  const byTournament = new Map<string, Contribution>()
  for (const row of detail.tournaments) {
    if (partner && row.doublesPartner && !samePartner(row.doublesPartner, partner)) continue
    const marked = targets(row)
    const reserve = marked.length === 0 && categoryKey(row.sourceEvent) === key
    for (const t of reserve ? [{ eventName: row.sourceEvent, credit: row.points }] : marked) {
      if (categoryKey(t.eventName) !== key) continue
      const id = row.tournamentId ? `id:${row.tournamentId.toUpperCase()}` : `${weekSortKey(row.week)}::${row.tournamentName.trim()}`
      const cur = byTournament.get(id)
      if (cur && cur.credit >= t.credit) continue
      byTournament.set(id, {
        tournament: row.tournamentName, tournamentId: row.tournamentId, playedIn: row.sourceEvent,
        week: row.week, credit: t.credit, dropsOn: dropsOn(row.week), listedAsCounting: !reserve,
      })
    }
  }
  return Array.from(byTournament.values())
}

const alive = (c: Contribution, onDay: string) => !c.dropsOn || c.dropsOn > onDay

/** The best TOP_N contributions still in the window on `onDay`. */
export function countedOn(cs: Contribution[], onDay: string): Contribution[] {
  return cs.filter((c) => alive(c, onDay))
    .sort((a, b) => b.credit - a.credit || weekSortKey(b.week).localeCompare(weekSortKey(a.week)))
    .slice(0, TOP_N)
}

const round = (n: number) => Math.round(n * 100) / 100
export const totalOn = (cs: Contribution[], onDay: string) => round(countedOn(cs, onDay).reduce((s, c) => s + c.credit, 0))

export interface Deduction {
  date: string
  dropping: Array<{ tournament: string; playedIn: string; credit: number }>
  /** Results that move into the top 10 in their place. */
  replacedBy: Array<{ tournament: string; playedIn: string; credit: number }>
  pointsBefore: number
  pointsAfter: number
  change: number
}

/** Every publication from `fromDay` (exclusive) to `toDay` (inclusive) at which
 *  the counted total changes. Assumes no new results. */
export function deductionSchedule(cs: Contribution[], fromDay: string, toDay: string): Deduction[] {
  const dates = Array.from(new Set(cs.map((c) => c.dropsOn).filter((d): d is string => !!d && d > fromDay && d <= toDay))).sort()
  const out: Deduction[] = []
  let before = countedOn(cs, fromDay)
  for (const date of dates) {
    const after = countedOn(cs, date)
    const inBefore = new Set(before), inAfter = new Set(after)
    const dropping = before.filter((c) => !inAfter.has(c))
    const pointsBefore = round(before.reduce((s, c) => s + c.credit, 0))
    const pointsAfter = round(after.reduce((s, c) => s + c.credit, 0))
    if (dropping.length > 0 || pointsAfter !== pointsBefore) {
      const brief = (c: Contribution) => ({ tournament: c.tournament, playedIn: c.playedIn, credit: c.credit })
      out.push({
        date, dropping: dropping.map(brief), replacedBy: after.filter((c) => !inBefore.has(c)).map(brief),
        pointsBefore, pointsAfter, change: round(pointsAfter - pointsBefore),
      })
    }
    before = after
  }
  return out
}

// ── Boards and players ──────────────────────────────────────────────────────

const membersOf = (e: RankingEntry): RankingPlayer[] =>
  e.players && e.players.length > 0 ? e.players : [{ name: e.name, slug: e.slug, ...(e.globalPlayerId ? { globalPlayerId: e.globalPlayerId } : {}) }]

const entryNames = (e: RankingEntry) => membersOf(e).map((m) => m.name)

function eventsFor(r: Ranking, category?: string): RankingEvent[] {
  if (!category) return r.events
  const key = categoryKey(category)
  if (!key) throw new Error(`Unknown category "${category}". Use e.g. "BS U15", "GD U13", "XD U17", "MS".`)
  return r.events.filter((e) => categoryKey(e.eventName) === key)
}

async function snapshot(provider: Provider): Promise<Ranking | null> {
  return readRankingCache(provider)
}

/** The detail to use for one member of a board entry, when cached. */
async function cachedDetail(provider: Provider, member: RankingPlayer | undefined): Promise<RankingPlayerDetail | null> {
  if (!member?.globalPlayerId) return null
  const c = await readRankingPlayerDetail(provider, member.globalPlayerId)
  return c?.detail ?? null
}

const norm = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase()

/** Does the board entry carry the player? `terms` are lower-cased name parts
 *  (the query and any nickname expansions); an exact slug also matches. */
function memberMatching(e: RankingEntry, query: string, terms: string[]): RankingPlayer | null {
  for (const m of membersOf(e)) {
    let slug = m.slug
    try { slug = decodeURIComponent(m.slug) } catch { /* keep raw */ }
    if (m.slug === query || slug === query) return m
    const name = norm(m.name), slugName = norm(slug.replace(/_/g, ' '))
    if (terms.some((t) => name.includes(t) || slugName.includes(t))) return m
  }
  return null
}

/** Age limit of a category key ("U15|m|s" → 15); null for open. */
export function ageLimit(key: string): number | null {
  const m = key.match(/^U(\d+)\|/)
  return m ? parseInt(m[1], 10) : null
}

/** Junior categories go by year of birth: in year `year`, U-N keeps players
 *  for whom year − birth year < N (U15 in 2027: born 2013 or later). */
export function eligibleIn(key: string, year: number, birthYear: number): boolean {
  const n = ageLimit(key)
  return n === null || year - birthYear < n
}

export interface RankingOptions {
  /** For a published-board-only consumer: use a scoped read-only snapshot and require a series date. */
  publishedBoardCacheDir?: string
  provider?: Provider
  category?: string
  player?: string
  asOf?: string
  limit?: number
  /** The site's search nicknames (key → name), e.g. ren → รวิณ ชูชัยศรี. */
  aliases?: Readonly<Record<string, string>>
  /** Base URL of the running app, for fetching a missing detail. Null: never fetch. */
  appUrl?: string | null
  fetchImpl?: typeof fetch
  /** Birth year of a ranked player by provider and slug; null when unknown. */
  birthYear?: (provider: Provider, slug: string) => number | null
}

type Eligibility = 'eligible' | 'aged_out' | 'unknown'

/** A board entry's standing in `year`: aged out when any member is past the
 *  category's age limit, unknown when a member's birth year is not known. */
function eligibility(opts: RankingOptions, provider: Provider, e: RankingEntry, key: string, year: number): { status: Eligibility; birthYears: Array<number | null> } {
  const years = membersOf(e).map((m) => opts.birthYear?.(provider, m.slug) ?? null)
  if (ageLimit(key) === null) return { status: 'eligible', birthYears: years }
  if (years.some((y) => y !== null && !eligibleIn(key, year, y))) return { status: 'aged_out', birthYears: years }
  return { status: years.some((y) => y === null) ? 'unknown' : 'eligible', birthYears: years }
}

interface Located {
  provider: Provider
  ranking: Ranking
  event: RankingEvent
  entry: RankingEntry
  member: RankingPlayer
}

async function fetchDetailViaApp(opts: RankingOptions, provider: Provider, slug: string): Promise<{ detail: RankingPlayerDetail | null; note?: string }> {
  if (!opts.appUrl) return { detail: null, note: 'not cached; fetching disabled' }
  const f = opts.fetchImpl ?? fetch
  try {
    const url = `${opts.appUrl.replace(/\/$/, '')}/api/players/ranking-detail?provider=${provider}&slug=${encodeURIComponent(slug)}`
    const res = await f(url, { signal: AbortSignal.timeout(25_000) })
    const body = await res.json().catch(() => ({})) as { detail?: RankingPlayerDetail; error?: string }
    if (res.ok && body.detail) return { detail: body.detail }
    return { detail: null, note: `app returned ${res.status}${body.error ? `: ${body.error}` : ''}` }
  } catch (err) {
    return { detail: null, note: `app unreachable: ${err instanceof Error ? err.message : String(err)}` }
  }
}

/** The player's own detail: the cached copy when it matches the current
 *  publication, else a fresh one from the app, else the stale copy. */
async function playerDetail(opts: RankingOptions, loc: Located): Promise<{ detail: RankingPlayerDetail | null; source: string; note?: string }> {
  const cached = await cachedDetail(loc.provider, loc.member)
  const current = publishDateForSeries(loc.ranking, loc.event.seriesId ?? '')
  if (cached && cached.publishDate === current) return { detail: cached, source: 'cache' }
  const fetched = await fetchDetailViaApp(opts, loc.provider, loc.member.slug)
  if (fetched.detail) return { detail: fetched.detail, source: 'fetched' }
  if (cached) return { detail: cached, source: `stale cache (${cached.publishDate})`, note: fetched.note }
  return { detail: null, source: 'none', note: fetched.note }
}

/** A board entry's points on `onDay`, assuming no new results: its current
 *  points less what its detail says will drop by then. `known` is false when
 *  no detail is cached (then its points are carried unchanged). */
async function projectEntry(provider: Provider, e: RankingEntry, key: string, fromDay: string, onDay: string,
  override?: { member: RankingPlayer; detail: RankingPlayerDetail }): Promise<{ points: number; tournaments: number; known: boolean }> {
  const members = membersOf(e)
  const lead = override?.member ?? members[0]
  const partner = members.find((m) => m !== lead)?.name
  const detail = override?.detail ?? await cachedDetail(provider, lead)
  if (!detail) return { points: e.points, tournaments: e.tournaments, known: false }
  const cs = contributionsFor(detail, key, partner)
  if (cs.length === 0) return { points: e.points, tournaments: e.tournaments, known: false }
  // Tournaments in the window: today's count less the listed results that
  // leave it by then (counted in the top 10 or not).
  const leaving = cs.filter((c) => alive(c, fromDay) && !alive(c, onDay)).length
  return {
    points: round(Math.max(0, e.points - (totalOn(cs, fromDay) - totalOn(cs, onDay)))),
    tournaments: Math.max(0, e.tournaments - leaving), known: true,
  }
}

interface Projected { entry: RankingEntry; points: number; tournaments: number; known: boolean; eligibility: Eligibility; birthYears: Array<number | null> }

/** The board on `onDay`: entries still eligible that year (or of unknown
 *  age), by projected points; and those who will have aged out. */
async function projectBoard(opts: RankingOptions, provider: Provider, ev: RankingEvent, fromDay: string, onDay: string,
  override?: { entry: RankingEntry; member: RankingPlayer; detail: RankingPlayerDetail }): Promise<{ ranked: Projected[]; agedOut: Projected[] }> {
  const key = categoryKey(ev.eventName)!
  const year = parseInt(onDay.slice(0, 4), 10)
  const all: Projected[] = []
  for (const e of ev.entries) {
    const p = await projectEntry(provider, e, key, fromDay, onDay, override && override.entry === e ? override : undefined)
    const el = eligibility(opts, provider, e, key, year)
    all.push({ entry: e, ...p, eligibility: el.status, birthYears: el.birthYears })
  }
  // Stable: equal points keep today's order.
  all.sort((a, b) => b.points - a.points || a.entry.rank - b.entry.rank)
  return { ranked: all.filter((p) => p.eligibility !== 'aged_out'), agedOut: all.filter((p) => p.eligibility === 'aged_out') }
}

const born = (p: Projected) => (p.birthYears.some((y) => y !== null) ? { born: p.birthYears.length === 1 ? p.birthYears[0] : p.birthYears } : {})

const boardRow = (e: RankingEntry) => ({
  rank: e.rank, players: entryNames(e), club: e.clubs?.join(' / ') ?? e.club, points: e.points, tournaments: e.tournaments,
  ...(e.previousRank !== undefined ? { previousRank: e.previousRank } : {}),
})

function checkAsOf(asOf: string | undefined): string | undefined {
  if (asOf === undefined) return undefined
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf) || Number.isNaN(Date.parse(asOf))) throw new Error('as_of must be a date, YYYY-MM-DD')
  return asOf
}

const ASSUMPTIONS = 'Projections assume no new results, weekly publication on Tuesdays and a 52-week window with the best '
  + `${TOP_N} results counting. Competitors without a cached ranking detail keep their current points. Junior categories go `
  + 'by year of birth: in a projected year Y, U-N keeps players with Y − birth year < N (U15 in 2027: born 2013 or later); '
  + 'older players are listed as agedOut, players of unknown birth year are kept and flagged. Players moving up bring only '
  + 'the results already credited to this category.'

// ── The tool ────────────────────────────────────────────────────────────────

export async function getRanking(opts: RankingOptions): Promise<unknown> {
  const asOf = checkAsOf(opts.asOf)
  const boardDir = opts.publishedBoardCacheDir
  if (boardDir !== undefined && (opts.player || asOf)) throw new Error('Only published boards are available')
  const providers = opts.provider ? [opts.provider] : PROVIDERS
  const limit = opts.limit ?? 20

  if (!opts.player) {
    if (!opts.category) throw new Error('Give a category (e.g. "BS U15"), a player, or both.')
    const boards = []
    for (const provider of providers) {
      const r = await (boardDir === undefined ? snapshot(provider) : readRankingCacheAt(boardDir, provider))
      if (!r) continue
      for (const ev of eventsFor(r, opts.category)) {
        const seriesDate = r.series?.find(s => s.seriesId === ev.seriesId)?.publishDate
        const fromDay = boardDir === undefined
          ? (publishDateIso(r.publishDate, provider) ?? isoDay(new Date()))
          : (typeof seriesDate === 'string' ? publishDateIso(seriesDate, provider) : null)
        if (!fromDay) continue
        const base = { provider, category: categoryLabel(categoryKey(ev.eventName)!), eventName: ev.eventName,
          publishDate: fromDay, entriesTotal: ev.entries.length }
        if (!asOf) { boards.push({ ...base, entries: ev.entries.slice(0, limit).map(boardRow) }); continue }
        const { ranked, agedOut } = await projectBoard(opts, provider, ev, fromDay, asOf)
        boards.push({
          ...base, asOf, projectedWithDetail: ranked.filter((p) => p.known).length + agedOut.filter((p) => p.known).length,
          agedOutCount: agedOut.length, birthYearUnknown: ranked.filter((p) => p.eligibility === 'unknown').length,
          entries: ranked.slice(0, limit).map((p, i) => ({
            projectedRank: i + 1, ...boardRow(p.entry), ...born(p), projectedPoints: p.points, projectedTournaments: p.tournaments,
            ...(p.known ? {} : { projectionKnown: false }), ...(p.eligibility === 'unknown' ? { birthYearUnknown: true } : {}),
          })),
          agedOut: agedOut.filter((p) => p.entry.rank <= limit * 2).map((p) => ({ rank: p.entry.rank, players: entryNames(p.entry), ...born(p), points: p.entry.points })),
        })
      }
    }
    if (boards.length === 0) throw new Error(`No ranking board for "${opts.category}"${opts.provider ? ` on ${opts.provider.toUpperCase()}` : ''}.`)
    return { ...(asOf ? { assumptions: ASSUMPTIONS } : {}), boards }
  }

  // A player: find every board entry they hold.
  // A nickname stands for the names it expands to — not for every name that
  // happens to contain it ("ren" would otherwise match "Lorenzo").
  const aliasTerms = aliasHits(opts.player, opts.aliases ?? {}).map((a) => norm(a.value))
  const terms = (aliasTerms.length > 0 ? Array.from(new Set(aliasTerms)) : [norm(opts.player)]).filter((t) => t.length > 0)
  const found: Located[] = []
  for (const provider of providers) {
    const r = await snapshot(provider)
    if (!r) continue
    for (const ev of eventsFor(r, opts.category)) {
      for (const entry of ev.entries) {
        const member = memberMatching(entry, opts.player, terms)
        if (member) found.push({ provider, ranking: r, event: ev, entry, member })
      }
    }
  }
  if (found.length === 0) {
    throw new Error(`"${opts.player}" is not on any ${opts.provider ? opts.provider.toUpperCase() + ' ' : ''}ranking board`
      + `${opts.category ? ` for ${opts.category}` : ''}. Rankings list the player's registered name (Thai on BAT, English on BWF).`)
  }
  // One person is one name per provider (Thai on BAT, English on BWF), so
  // two names on the same provider means two people.
  const people = new Map<string, string>()
  for (const f of found) people.set(`${f.provider}:${f.member.globalPlayerId ?? f.member.slug}`, f.member.name)
  const namesOn = (p: Provider) => new Set(found.filter((f) => f.provider === p).map((f) => norm(f.member.name)))
  if (PROVIDERS.some((p) => namesOn(p).size > 1)) {
    return {
      ambiguous: true,
      message: 'Several players match; ask again with a fuller name or one of these playerKeys.',
      candidates: Array.from(people.entries()).map(([k, name]) => {
        const [provider] = k.split(':')
        const f = found.find((x) => x.provider === provider && x.member.name === name)!
        return { provider, name, playerKey: f.member.slug, club: f.entry.club }
      }),
    }
  }

  const rankings = []
  for (const loc of found) {
    const key = categoryKey(loc.event.eventName)!
    const fromDay = publishDateIso(loc.ranking.publishDate, loc.provider) ?? isoDay(new Date())
    const partner = membersOf(loc.entry).find((m) => m !== loc.member)?.name
    const horizon = asOf ?? isoDay(new Date(Date.parse(fromDay) + DEFAULT_HORIZON_DAYS * DAY))
    const { detail, source, note } = await playerDetail(opts, loc)
    const row: Record<string, unknown> = {
      provider: loc.provider, category: categoryLabel(key), eventName: loc.event.eventName, publishDate: fromDay,
      rank: loc.entry.rank, points: loc.entry.points, tournaments: loc.entry.tournaments,
      ...(loc.entry.previousRank !== undefined ? { previousRank: loc.entry.previousRank } : {}),
      ...(partner ? { partner } : {}), entriesTotal: loc.event.entries.length, detailSource: source, ...(note ? { detailNote: note } : {}),
    }
    if (detail) {
      const cs = contributionsFor(detail, key, partner)
      const counted = new Set(countedOn(cs, fromDay))
      const computed = totalOn(cs, fromDay)
      // BAT's player page sometimes lists fewer results than its own board
      // total counts (seen on U17/U19 players: 2 of 10 results missing). Those
      // points have no date, so they are carried unchanged.
      const unlisted = round(loc.entry.points - computed)
      if (Math.abs(unlisted) > 1) {
        row.unlistedPoints = unlisted
        row.unlistedNote = unlisted > 0
          ? `The ${loc.provider.toUpperCase()} player page lists results worth ${unlisted} points fewer than the board total. `
            + 'Their dates are unknown, so they are assumed to stay; projections for this entry are less certain.'
          : 'The listed results add up to more than the board total (the detail may be newer or older than the board); projections may be off.'
      }
      row.results = cs
        .slice().sort((a, b) => weekSortKey(b.week).localeCompare(weekSortKey(a.week)))
        .map((c) => ({ ...c, counted: counted.has(c) }))
      const shift = Math.abs(unlisted) > 1 ? unlisted : 0
      row.deductions = deductionSchedule(cs, fromDay, horizon).map((d) => (shift
        ? { ...d, pointsBefore: round(d.pointsBefore + shift), pointsAfter: round(d.pointsAfter + shift) }
        : d))
      row.deductionsUntil = horizon
      if (asOf) {
        const { ranked, agedOut } = await projectBoard(opts, loc.provider, loc.event, fromDay, asOf, { entry: loc.entry, member: loc.member, detail })
        const mine = agedOut.find((p) => p.entry === loc.entry)
        if (mine) {
          row.projection = {
            asOf, eligible: false, ...born(mine), points: mine.points,
            note: `Aged out: ${categoryLabel(key)} in ${asOf.slice(0, 4)} is for players born ${parseInt(asOf.slice(0, 4), 10) - ageLimit(key)! + 1} or later.`,
          }
        } else {
          const at = ranked.findIndex((p) => p.entry === loc.entry)
          const me = ranked[at]
          const neighbour = (p: Projected, i: number) => ({
            projectedRank: i + 1, players: entryNames(p.entry), ...born(p), rankNow: p.entry.rank, pointsNow: p.entry.points,
            projectedPoints: p.points, projectedTournaments: p.tournaments,
            ...(p.known ? {} : { projectionKnown: false }), ...(p.eligibility === 'unknown' ? { birthYearUnknown: true } : {}),
          })
          row.projection = {
            asOf, ...(me.eligibility === 'unknown' ? { birthYearUnknown: true } : {}), points: me.points, tournaments: me.tournaments, change: round(me.points - loc.entry.points),
            rank: at + 1, rankNow: loc.entry.rank, agedOutAhead: agedOut.filter((p) => p.entry.rank < loc.entry.rank).length,
            competitorsWithDetail: ranked.filter((p) => p.known).length, competitorsTotal: ranked.length,
            around: ranked.slice(Math.max(0, at - 3), at + 4).map((p) => neighbour(p, ranked.indexOf(p))),
          }
        }
      }
    }
    rankings.push(row)
  }
  return { player: Array.from(new Set(found.map((f) => f.member.name))).join(' / '), ...(asOf || rankings.some((r) => 'deductions' in r) ? { assumptions: ASSUMPTIONS } : {}), rankings }
}
