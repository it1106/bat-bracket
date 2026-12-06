import type { MatchScheduleGroup } from './types'

type DayResult = { groups: MatchScheduleGroup[]; response: Response }
const requests = new Map<string, { pending: Promise<DayResult>; expires: number }>()

/** Share the short-lived response between existing future-day prefetch and
 * the on-demand player lookup. A failed lookup must not become an empty day. */
export function readPlayerScheduleDay(id: string, date: string): Promise<DayResult> {
  const url = `/api/matches?tournament=${encodeURIComponent(id)}&date=${encodeURIComponent(date)}`
  const now = Date.now()
  for (const [key, value] of Array.from(requests)) if (value.expires <= now) requests.delete(key)
  const reused = requests.get(url)
  if (reused) return reused.pending
  const pending = fetch(url).then(async res => {
    const data = await res.json()
    if (!res.ok || !Array.isArray(data?.groups)) throw new Error('Schedule unavailable')
    return { groups: data.groups, response: res }
  })
  const entry = { pending, expires: Infinity }
  requests.set(url, entry)
  void pending.then(
    () => { entry.expires = Date.now() + 30_000 },
    () => { if (requests.get(url) === entry) requests.delete(url) },
  )
  return pending
}
