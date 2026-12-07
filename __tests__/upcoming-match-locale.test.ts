import { formatMatchTime, formatPublishDate } from '@/lib/upcoming-match'

describe('localized date formatting', () => {
  it('converts BAT Thai weekday and Buddhist Era year to English in EN mode', () => {
    expect(formatMatchTime('อ. 8/12/2569 9:00', 'en')).toBe('Tue 8/12/2026 9:00')
    expect(formatMatchTime('จ. 7/12/2569 20:00', 'en')).toBe('Mon 7/12/2026 20:00')
  })

  it('keeps BAT Thai date intact in TH mode', () => {
    expect(formatMatchTime('อ. 8/12/2569 9:00', 'th')).toBe('อ. 8/12/2569 9:00')
  })

  it('formats ISO timestamps into DD/MM/YY HH:MM', () => {
    expect(formatMatchTime('2026-11-05 12:00:00', 'en')).toBe('05/11/26 12:00')
  })

  it('formats BAT Buddhist Era ranking publish dates in EN mode and preserves TH mode', () => {
    expect(formatPublishDate('1/12/2569', 'en')).toBe('1 Dec 2026')
    expect(formatPublishDate('1/12/2569', 'th')).toBe('1/12/2569')
    expect(formatPublishDate('12/1/2026', 'en')).toBe('12/1/2026')
  })
})
