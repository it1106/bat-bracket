import { collectScheduleCategories, matchCategoryOf, matchInCategory } from '@/lib/scheduleCategories'
import type { MatchEntry, MatchScheduleGroup } from '@/lib/types'

const mkMatch = (draw: string, eventName?: string): MatchEntry => ({
  draw,
  drawNum: '1',
  eventId: '1',
  eventName,
  round: 'R16',
  team1: [],
  team2: [],
  scores: [],
  winner: null,
  walkover: false,
  court: '',
  retired: false,
  nowPlaying: false,
})

describe('scheduleCategories', () => {
  it('extracts age groups and Open labels', () => {
    expect(matchCategoryOf(mkMatch('BS U15'))).toBe('U15')
    expect(matchCategoryOf(mkMatch('XD u17'))).toBe('U17')
    expect(matchCategoryOf(mkMatch('MS Open'))).toBe('Open')
    expect(matchCategoryOf(mkMatch('MS ทั่วไป'))).toBe('Open')
    expect(matchCategoryOf(mkMatch('MS'))).toBeNull()
  })

  it('collects unique categories sorted naturally with Open last', () => {
    const groups: MatchScheduleGroup[] = [
      {
        type: 'time',
        time: '09:00',
        matches: [mkMatch('MS Open'), mkMatch('BS U17'), mkMatch('GS U11'), mkMatch('XD U17')],
      },
      {
        type: 'time',
        time: '10:00',
        matches: [mkMatch('BD U15'), mkMatch('MS U9')],
      },
    ]
    expect(collectScheduleCategories(groups)).toEqual(['U9', 'U11', 'U15', 'U17', 'Open'])
  })

  it('matches category filter accurately', () => {
    const m = mkMatch('XD U17')
    expect(matchInCategory(m, '')).toBe(true)
    expect(matchInCategory(m, 'U17')).toBe(true)
    expect(matchInCategory(m, 'U15')).toBe(false)
  })
})
