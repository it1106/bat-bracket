import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { writeMatchDb } from '@/lib/match-db/build'
import { MatchDbReader } from '@/lib/match-db/query'
import { nameToSlug } from '@/lib/playerIndex'
import { match, tournament } from '../fixtures/matchDbFixtures'

/** One tournament where player `name` (id 1) entered under `club`. */
const t = (id: string, day: string, entries: Record<string, string>) => {
  const names = Object.keys(entries)
  return tournament(id, `Event ${id}`, day, names.map((n, i) => match({
    draw: 'BS U13', winner: 1, dateIso: day, scores: [{ t1: 15, t2: 3 }],
    team1: [{ name: n, playerId: String(i + 1) }], team2: [{ name: `คู่แข่ง ${id} ${i}`, playerId: String(100 + i) }],
  })), Object.fromEntries(names.map((n, i) => [String(i + 1), entries[n]])))
}

let dir: string, reader: MatchDbReader
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-switch-'))
  const file = path.join(dir, 'm.db')
  writeMatchDb(file, { byProvider: { bat: [
    t('T1', '2025-01-10', { 'ย้าย หนึ่ง': 'ซาตี๋', 'ไปกลับ สอง': 'ทีมเอ', 'สาม ทีม': 'ก', 'โรง เรียน': 'ซาตี๋' }),
    t('T2', '2025-03-10', { 'ย้าย หนึ่ง': 'ซาตี๋', 'ไปกลับ สอง': 'ทีมบี', 'สาม ทีม': 'ข', 'โรง เรียน': 'รร.พิทักษ์ศิษย์วิทยา' }),
    t('T3', '2025-06-10', { 'ย้าย หนึ่ง': 'บ้านทองหยอด', 'ไปกลับ สอง': 'ทีมเอ', 'สาม ทีม': 'ค', 'โรง เรียน': 'ซาตี๋' }),
    t('T4', '2025-09-10', { 'ย้าย หนึ่ง': 'บ้านทองหยอด' }),
  ], bwf: [] }, levels: {}, links: [], sourceVersion: 'sv' })
  reader = new MatchDbReader(file)
})
afterAll(() => { reader.close(); fs.rmSync(dir, { recursive: true, force: true }) })

test('a one-way switch between club entry names is recorded with both dates', () => {
  expect(reader.entrySwitches(nameToSlug('ย้าย หนึ่ง'))).toEqual([{
    fromClub: 'ซาตี๋', toClub: 'บ้านทองหยอด',
    lastAsFrom: '2025-03-10', lastTournamentAsFrom: 'Event T2',
    firstAsTo: '2025-06-10', firstTournamentAsTo: 'Event T3',
  }])
})

test('going back and forth is not a switch', () => {
  expect(reader.entrySwitches(nameToSlug('ไปกลับ สอง'))).toEqual([])
})

test('several switches come newest first', () => {
  expect(reader.entrySwitches(nameToSlug('สาม ทีม')).map(s => `${s.fromClub}→${s.toClub}`)).toEqual(['ข→ค', 'ก→ข'])
})

test('a school entry in between is not a club switch', () => {
  expect(reader.entrySwitches(nameToSlug('โรง เรียน'))).toEqual([])
})
