import { recordBwfFetch, getBwfFetchStats } from '@/lib/bwf-fetch-stats'
import { getDailyHistory } from '@/lib/daily-history'
import { getAllTimeHighs } from '@/lib/records'
import { recordSiteRequest } from '@/lib/site-requests'

describe('recordBwfFetch', () => {
  it('feeds the daily history and the all-time highs, like the BAT counts', () => {
    recordBwfFetch('/api/tournaments?x=1', true)
    recordBwfFetch('/api/players/7', true)
    recordBwfFetch('/api/players/8', false)
    const { today, failedToday, lastHour } = getBwfFetchStats()
    expect([today, failedToday, lastHour]).toEqual([3, 1, 3])
    expect(getDailyHistory(1)[0]).toMatchObject({ bwf: 3 })
    const highs = getAllTimeHighs()
    expect(highs.bwfDay?.value).toBe(3)
    expect(highs.bwfHour?.value).toBe(3)
    expect(highs.bwfFailedDay?.value).toBe(1)
  })
})

describe('recordSiteRequest', () => {
  it('feeds the site request all-time highs', () => {
    recordSiteRequest('/api/bracket?x=1', 200, 50)
    recordSiteRequest('/api/bracket?x=2', 200, 60)
    const highs = getAllTimeHighs()
    expect(highs.siteDay?.value).toBe(2)
    expect(highs.siteHour?.value).toBe(2)
  })
})
