export interface BwfPageMeta {
  tmtId: number
  tournamentCode: string
  slug: string
  name: string
  token: string
}

const RX = {
  // matches `mainTmtId: 5726,` — use mainTmtId (more authoritative)
  tmtId: /\bmainTmtId\s*:\s*(\d+)/,
  tournamentCode: /\btournamentCode\s*:\s*['"]([0-9A-Fa-f-]{36})['"]/,
  slug: /\btournamentSlug\s*:\s*['"]([^'"]+)['"]/,
  // title looks like: <title>Tournament | MITH YONEX ...</title>
  // NOTE: the landing tab — and so the title's prefix — varies. "Tournament |"
  // and "Results |" both parse. But on 12-Nov-2026, tmtId 5774 (four days before
  // its start, draws already published) served "Draw MD U15 - <Name>": no pipe,
  // so this misses and the caller must fall back to the detail API (see
  // sidecarFieldsFromDetail). Don't "fix" this by also splitting on " - ":
  // real event names contain it (e.g. "เทศบาลนครนครสวรรค์ - OPEN CHAMPIONSHIP 2025").
  name: /<title>\s*[^|<]*\|\s*([^<]+?)\s*<\/title>/,
  // The token has shipped in two shapes: a JS object literal (`token: "..."`)
  // and, since the site's 2026 rework, HTML-entity-encoded JSON inside an
  // element attribute (`&quot;token&quot;:&quot;...&quot;`). Accept an optional
  // quote — real or the &quot; entity — around the key, and either quote style
  // around the value. The value class excludes & so it stops at the closing
  // &quot; entity rather than swallowing it.
  token: /(?:&quot;|["'])?\btoken\b(?:&quot;|["'])?\s*:\s*(?:&quot;|["'])([^"'&]+)(?:&quot;|["'])/,
}

// BWF HTML-escapes tournament names: on 05-Dec-2026 tmtId 5878's <title> read
// "U17 &amp; U15", and the escaped form went straight into the sidecar and onto
// the site. Decode in one pass, so "&amp;lt;" becomes "&lt;", not "<".
// Mirrored in scripts/seed-bwf-tournament.cjs.
const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

export function decodeHtmlEntities(s: string): string {
  return s.replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m
    }
    const k = e.toLowerCase()
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, k) ? NAMED_ENTITIES[k] : m
  })
}

export function extractTokenFromHtml(html: string): string | null {
  return RX.token.exec(html)?.[1] ?? null
}

export function extractMetaFromPageHtml(html: string): BwfPageMeta | null {
  const tmtId = RX.tmtId.exec(html)?.[1]
  const tournamentCode = RX.tournamentCode.exec(html)?.[1]
  const slug = RX.slug.exec(html)?.[1]
  const name = RX.name.exec(html)?.[1]
  const token = RX.token.exec(html)?.[1]
  if (!tmtId || !tournamentCode || !slug || !name || !token) return null
  return {
    tmtId: Number(tmtId),
    tournamentCode: tournamentCode.toUpperCase(),
    slug,
    name: decodeHtmlEntities(name),
    token,
  }
}

// The numeric tournament id lives in the path: /tournament/<id>/<slug>/…
const TMT_ID_IN_URL = /\/tournament\/(\d+)(?:\/|$)/

export function parseTmtIdFromBwfUrl(url: string): number | null {
  const m = TMT_ID_IN_URL.exec(url)
  return m ? Number(m[1]) : null
}

// Sidecar fields (everything a SidecarEntry needs except resolvedAt), the shape
// saveSidecarEntry consumes. Kept structural so we don't import the sidecar type
// into this pure module.
export interface BwfSidecarFields {
  tmtId: number
  tournamentCode: string
  slug: string
  name: string
  startDateIso: string
  endDateIso: string
}

// A "YYYY-MM-DD HH:MM:SS" (or already-ISO) datetime → the date part. Anything
// that doesn't start with a date collapses to '' so the sidecar stays lenient.
function isoDateOnly(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(raw.trim())
  return m ? m[1] : ''
}

// Fallback for when the HTML page yields no usable meta: the extranet API's
// vue-tournament-detail (keyed by tmtId, no HTML scrape) returns the same
// identity fields. Map its `results` object into sidecar fields. Returns null
// unless every required identity field (id, code, name, slug) is present.
//
// Two distinct triggers, not just one:
//   - Cloudflare challenges the page (no HTML to parse at all);
//   - the page returns 200 but `name` doesn't extract, because the landing tab
//     titled itself "Draw MD U15 - <Name>" with no "|" (see RX.name above).
// The second was observed on tmtId 5774 and is not predictable from the dates
// alone: fixtures/bwf/tournament-page.html was captured five days before 5726's
// start and does have a pipe ("Tournament | ..."). So treat this path as
// routine, not an emergency, and don't assume which events will need it.
export function sidecarFieldsFromDetail(results: unknown): BwfSidecarFields | null {
  if (!results || typeof results !== 'object') return null
  const r = results as Record<string, unknown>
  const id = typeof r.id === 'number' ? r.id : typeof r.id === 'string' ? Number(r.id) : NaN
  const code = typeof r.code === 'string' ? r.code : ''
  const name = typeof r.name === 'string' ? decodeHtmlEntities(r.name) : ''
  const slug = typeof r.slug === 'string' ? r.slug : ''
  if (!Number.isFinite(id) || !code || !name || !slug) return null
  return {
    tmtId: id,
    tournamentCode: code.toUpperCase(),
    slug,
    name,
    startDateIso: isoDateOnly(r.start_date),
    endDateIso: isoDateOnly(r.end_date),
  }
}

const MONTHS: Record<string, string> = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
}

const SAME_MONTH = /class="live-date">\s*(\d{1,2})\s*-\s*(\d{1,2})\s+([A-Za-z]{3,9})/
const CROSS_MONTH = /class="live-date">\s*(\d{1,2})\s+([A-Za-z]{3,9})\s*-\s*(\d{1,2})\s+([A-Za-z]{3,9})/
const YEAR_FROM_SLUG = /tournamentSlug\s*:\s*['"][^'"]*?(\d{4})['"]/

export function extractDatesFromPageHtml(html: string): { startDateIso: string; endDateIso: string } | null {
  const year = YEAR_FROM_SLUG.exec(html)?.[1]
  if (!year) return null

  const cross = CROSS_MONTH.exec(html)
  if (cross) {
    const m1 = MONTHS[cross[2].slice(0, 3).toLowerCase()]
    const m2 = MONTHS[cross[4].slice(0, 3).toLowerCase()]
    if (!m1 || !m2) return null
    return {
      startDateIso: `${year}-${m1}-${cross[1].padStart(2, '0')}`,
      endDateIso: `${year}-${m2}-${cross[3].padStart(2, '0')}`,
    }
  }

  const same = SAME_MONTH.exec(html)
  if (same) {
    const m = MONTHS[same[3].slice(0, 3).toLowerCase()]
    if (!m) return null
    return {
      startDateIso: `${year}-${m}-${same[1].padStart(2, '0')}`,
      endDateIso: `${year}-${m}-${same[2].padStart(2, '0')}`,
    }
  }

  return null
}
