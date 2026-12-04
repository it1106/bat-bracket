import { aliasHits, expandAliasTerm } from '@/lib/searchAliasExpand'

const ALIASES = { ren: 'รวิณ', 'ren-en': 'Ravin CHUCHAISRI', kba: 'เกษมศักดิ์ Badminton Academy' }

describe('expandAliasTerm', () => {
  test('keeps the term and adds every alias whose key starts with it, lowercased', () => {
    expect(expandAliasTerm(' Ren ', ALIASES)).toEqual(['ren', 'รวิณ', 'ravin chuchaisri'])
    expect(expandAliasTerm('ren-', ALIASES)).toEqual(['ren-', 'ravin chuchaisri'])
  })

  test('one character expands nothing; an empty term is nothing', () => {
    expect(expandAliasTerm('r', ALIASES)).toEqual(['r'])
    expect(expandAliasTerm('  ', ALIASES)).toEqual([])
  })
})

describe('aliasHits', () => {
  test('the matching aliases as key and full name', () => {
    expect(aliasHits('REN', ALIASES)).toEqual([{ key: 'ren', value: 'รวิณ' }, { key: 'ren-en', value: 'Ravin CHUCHAISRI' }])
    expect(aliasHits('zz', ALIASES)).toEqual([])
  })
})
