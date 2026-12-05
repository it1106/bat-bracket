import { archiveFileFor, splitDoneLines, yearFromText } from '@/lib/tournaments-archive'

describe('yearFromText', () => {
  it('reads a Gregorian year', () => {
    expect(yearFromText('YONEX RISING STAR 2025')).toBe('2025')
  })
  it('converts a Thai Buddhist-era year', () => {
    expect(yearFromText('โตโยต้า เยาวชน ประจำปี 2569')).toBe('2026')
  })
  it('reads the year from a BWF URL slug', () => {
    expect(yearFromText('https://bwfbadminton.com/tournament/5413/korea-junior-2025/')).toBe('2025')
  })
  it('ignores the numeric id in a BWF URL', () => {
    expect(yearFromText('https://bwfbadminton.com/tournament/2025/no-year-here/')).toBeNull()
  })
  it('is null when there is no year', () => {
    expect(yearFromText('เทศบาลเมืองสุโขทัยธานีคัพ ครั้งที่4')).toBeNull()
  })
})

describe('archiveFileFor', () => {
  it('names BAT and BWF files by year', () => {
    expect(archiveFileFor('AAA Old 2025 [done]', () => null)).toBe('bat-2025.txt')
    expect(archiveFileFor('@bwf https://x/t/1/y-2026/ [done]', () => null)).toBe('bwf-2026.txt')
  })
  it('prefers the known start date over the year in the name', () => {
    expect(archiveFileFor('AAA Season 2025 [done]', () => '2026-01-10')).toBe('bat-2026.txt')
  })
  it('falls back to undated', () => {
    expect(archiveFileFor('AAA No year [done]', () => null)).toBe('bat-undated.txt')
  })
})

describe('splitDoneLines', () => {
  const text = [
    '# header',
    '# level AAAA1111-2222-3333-4444-555555555555 1',
    'AAAA1111-2222-3333-4444-555555555555 Live 2026',
    'BBBB1111-2222-3333-4444-555555555555 Old 2025 [done]',
    '',
    '@bwf https://x/t/1/open-2026/ [done]',
    '@bwf https://x/t/2/next-2026/',
    '',
  ].join('\n')

  it('keeps live lines, comments and directives, and buckets done lines', () => {
    const { kept, moved } = splitDoneLines(text, () => null)
    expect(kept).toBe([
      '# header',
      '# level AAAA1111-2222-3333-4444-555555555555 1',
      'AAAA1111-2222-3333-4444-555555555555 Live 2026',
      '',
      '@bwf https://x/t/2/next-2026/',
      '',
    ].join('\n'))
    expect(moved).toEqual(new Map([
      ['bat-2025.txt', ['BBBB1111-2222-3333-4444-555555555555 Old 2025 [done]']],
      ['bwf-2026.txt', ['@bwf https://x/t/1/open-2026/ [done]']],
    ]))
  })

  it('moves nothing when nothing is done', () => {
    const { kept, moved } = splitDoneLines('AAA Live\n', () => null)
    expect(kept).toBe('AAA Live\n')
    expect(moved.size).toBe(0)
  })
})
