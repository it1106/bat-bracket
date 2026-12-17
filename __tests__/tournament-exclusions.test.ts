import { loadExclusions } from '@/lib/tournament-exclusions'
import fs from 'fs'

describe('loadExclusions', () => {
  afterEach(() => jest.restoreAllMocks())

  // Reads the real public/tournaments.txt: pins which series are hidden.
  test.each([
    'กีฬาอาวุโสแห่งชาติ รอบมหกรรมครั้งที่ 8',
    'คัดภาค 3 กีฬาอาวุโสแห่งชาติครั้งที่ 9',
    'SAWASDEE CUP 2026',
    '7 thThailand Open Masters Games 2027',
    'Individualกีฬาบุคลากรมหาวิทยาลัยแห่งประเทศไทย ครั้งที่42  มศว เกมส์',
  ])('hides %s', (name) => expect(loadExclusions()(null, name)).toBe(true))

  test.each([
    'BAT-VICTOR-SNNP-SINGHA-PONSANA BADMINTON CHAMPIONSHIPS 2026 Presented by MITH',
    'โตโยต้าชิงชนะเลิศแห่งประเทศไทย ประจำปี 2568',
    'Individaulกีฬาสาธิตสามัคคี ครั้งที่49 คำมอกหลวงเกมส์',
    'YOUNG – PHRAE MASTER 2026',
    'PSTM Thailand Masters 2027',
    'คัดภาค 3 กีฬาเยาวชนแห่งชาติครั้งที่ 42',
  ])('keeps %s', (name) => expect(loadExclusions()(null, name)).toBe(false))

  test('an unreadable list excludes nothing', () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    jest.spyOn(fs, 'readFileSync').mockImplementation(() => { throw new Error('gone') })
    expect(loadExclusions()('X', 'SAWASDEE CUP 2026')).toBe(false)
  })
})
