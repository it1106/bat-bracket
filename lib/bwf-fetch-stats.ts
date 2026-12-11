import { sharedCounter, type BatFetchStats } from './bat-fetch-stats'
import { sharedLatency, type LatencyStats } from './bat-latency'
import { observeHigh } from './records'
import { noteDaily } from './daily-history'

// Requests the headless browser makes to the BWF API, for /bmstats: today's
// total, failures and the past 60 minutes, saved to disk like the BAT counts;
// and how long BWF took to answer over the past hour, kept in memory like BAT's.
// Also feeds the all-time highs and the daily history, as the BAT counts do.

const bwfFetches = sharedCounter('__bwfFetchStats', 'bwf-fetch-stats.json', { countStarts: false })
const bwfLatency = sharedLatency('__bwfLatency')

export function recordBwfFetch(path: string, ok: boolean): void {
  const kind = path.split('?')[0].split('/').filter(Boolean)[0] ?? 'other'
  bwfFetches.record(kind, ok)
  const { today, failedToday, lastHour } = bwfFetches.totals()
  observeHigh('bwfDay', today)
  observeHigh('bwfHour', lastHour)
  observeHigh('bwfFailedDay', failedToday)
  noteDaily('bwf', today)
}

export function getBwfFetchStats(): BatFetchStats {
  return bwfFetches.stats()
}

/** Called by the BWF transport with how long BWF took to answer one request. */
export function recordBwfLatency(ms: number): void {
  bwfLatency.record(ms)
}

export function getBwfLatency(): LatencyStats {
  return bwfLatency.stats()
}
