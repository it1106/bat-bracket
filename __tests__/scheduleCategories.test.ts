import { collectScheduleCategories, collectScheduleDisciplines, matchCategoryOf, matchDisciplineOf, matchInCategory, matchInDiscipline } from '@/lib/scheduleCategories'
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

describe('schedule disciplines', () => {
  it('maps BAT, BWF and Thai event names to BS/BD/GS/GD/XD', () => {
    expect(matchDisciplineOf(mkMatch('BS U15'))).toBe('BS')
    expect(matchDisciplineOf(mkMatch('MS-U17'))).toBe('BS')
    expect(matchDisciplineOf(mkMatch('MS15-1'))).toBe('BS')
    expect(matchDisciplineOf(mkMatch('MS Pro1-2'))).toBe('BS')
    expect(matchDisciplineOf(mkMatch('WS'))).toBe('GS')
    expect(matchDisciplineOf(mkMatch('MD'))).toBe('BD')
    expect(matchDisciplineOf(mkMatch('WD-U19'))).toBe('GD')
    expect(matchDisciplineOf(mkMatch('GD U13 - Group A'))).toBe('GD')
    expect(matchDisciplineOf(mkMatch('xd u17'))).toBe('XD')
    expect(matchDisciplineOf(mkMatch('มัธยมต้น ชายเดี่ยว'))).toBe('BS')
    expect(matchDisciplineOf(mkMatch('ประถม หญิงคู่'))).toBe('GD')
    expect(matchDisciplineOf(mkMatch('มัธยมปลาย คู่ผสม'))).toBe('XD')
    expect(matchDisciplineOf(mkMatch("Men's Singles"))).toBe('BS')
    expect(matchDisciplineOf(mkMatch("Girls' Doubles U15"))).toBe('GD')
    expect(matchDisciplineOf(mkMatch('Mixed Doubles'))).toBe('XD')
    expect(matchDisciplineOf(mkMatch('Team 1'))).toBeNull()
  })

  it('prefers the event name over the draw name', () => {
    expect(matchDisciplineOf(mkMatch('Group A', 'GS U11'))).toBe('GS')
  })

  it('collects disciplines in BS, BD, GS, GD, XD order', () => {
    const groups: MatchScheduleGroup[] = [
      { type: 'time', time: '09:00', matches: [mkMatch('XD U17'), mkMatch('WS'), mkMatch('MS-U15'), mkMatch('BS U11')] },
    ]
    expect(collectScheduleDisciplines(groups)).toEqual(['BS', 'GS', 'XD'])
  })

  it('filters by discipline and age together', () => {
    const m = mkMatch('MS-U17')
    expect(matchInDiscipline(m, '')).toBe(true)
    expect(matchInDiscipline(m, 'BS')).toBe(true)
    expect(matchInDiscipline(m, 'BD')).toBe(false)
    expect(matchInDiscipline(m, 'BS') && matchInCategory(m, 'U17')).toBe(true)
  })
})
