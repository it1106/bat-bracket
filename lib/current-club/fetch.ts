import { batFetch } from '@/lib/bat-fetch'
import { extractProfileUrl, parseGlobalProfileDetails } from '@/lib/scraper'

const BAT = 'https://bat.tournamentsoftware.com'
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml',
}

async function defaultFetchHtml(url: string): Promise<string> {
  const res = await batFetch('player-club', url, { headers: HEADERS })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.text()
}

const absolute = (url: string) => (url.startsWith('http') ? url : `${BAT}${url}`)

/** The club on a BAT player's profile. With a known profile URL that is one
 *  request; otherwise the tournament player page is read first for the link. */
export async function fetchProfileClub(opts: {
  profileUrl?: string
  tournamentId?: string
  playerId?: string
  fetchHtml?: (url: string) => Promise<string>
}): Promise<{ club: string | null; profileUrl: string }> {
  const fetchHtml = opts.fetchHtml ?? defaultFetchHtml
  let profileUrl = opts.profileUrl
  if (!profileUrl) {
    if (!opts.tournamentId || !opts.playerId) throw new Error('no profile URL or tournament player')
    const page = await fetchHtml(`${BAT}/sport/player.aspx?id=${opts.tournamentId}&player=${opts.playerId}`)
    profileUrl = extractProfileUrl(page)
    if (!profileUrl.includes('/player-profile/')) throw new Error('no profile link on the tournament player page')
  }
  const html = await fetchHtml(absolute(profileUrl))
  // A removed profile or a maintenance page can come back 200; never read
  // one as "no club".
  if (!/class="media__title\b/.test(html)) throw new Error('not a player profile page')
  const { club } = parseGlobalProfileDetails(html)
  return { club: club || null, profileUrl }
}
