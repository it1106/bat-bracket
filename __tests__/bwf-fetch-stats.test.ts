import { recordBwfFetch, getBwfFetchStats } from '@/lib/bwf-fetch-stats'
import { getDailyHistory } from '@/lib/daily-history'
import { getAllTimeHighs } from '@/lib/records'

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
