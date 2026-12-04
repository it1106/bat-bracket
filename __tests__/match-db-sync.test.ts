import Database from 'better-sqlite3'
import fs from 'fs'
import os from 'os'
import path from 'path'
import * as build from '@/lib/match-db/build'
import { syncMatchDb } from '@/lib/match-db/sync'
import { fixtureInputs, match } from '../fixtures/matchDbFixtures'

jest.mock('../lib/match-db/build', () => {
  const actual = jest.requireActual('../lib/match-db/build')
  return { ...actual, writeMatchDb: jest.fn(actual.writeMatchDb) }
})

const noExtras = async () => ({ levels: {}, links: [] })

function count(file: string): number {
  const db = new Database(file, { readonly: true })
  try { return (db.prepare('SELECT count(*) n FROM matches').get() as { n: number }).n } finally { db.close() }
}
function tmpFiles(dir: string): string[] { return fs.readdirSync(dir).filter(f => f.endsWith('.tmp')) }

describe('syncMatchDb', () => {
  let dir: string, file: string
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'matchdb-sync-'))
    file = path.join(dir, 'batmatch.db')
  })
  afterEach(() => { jest.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }) })

  test('builds when no db exists', async () => {
    const { bat, bwf } = fixtureInputs()
    await expect(syncMatchDb({ bat: [bat], bwf: [bwf] }, { file, loadExtras: noExtras })).resolves.toEqual({ status: 'built', matches: 3 })
    expect(count(file)).toBe(3)
  })

  test('skips when source version unchanged', async () => {
    const { bat, bwf } = fixtureInputs()
    await syncMatchDb({ bat: [bat], bwf: [bwf] }, { file, loadExtras: noExtras })
    const before = fs.statSync(file).mtimeMs
    await expect(syncMatchDb({ bat: [bat], bwf: [bwf] }, { file, loadExtras: noExtras })).resolves.toEqual({ status: 'unchanged' })
    expect(fs.statSync(file).mtimeMs).toBe(before)
  })

  test('rebuilds when inputs change', async () => {
    const { bat, bwf } = fixtureInputs()
    await syncMatchDb({ bat: [bat], bwf: [bwf] }, { file, loadExtras: noExtras })
    bat.data.groups[0].matches.push(match({
      draw: 'GS U13', winner: 1, team1: [{ name: 'New One', playerId: '90' }], team2: [{ name: 'New Two', playerId: '91' }],
      scores: [{ t1: 21, t2: 3 }, { t1: 21, t2: 4 }],
    }))
    await expect(syncMatchDb({ bat: [bat], bwf: [bwf] }, { file, loadExtras: noExtras })).resolves.toEqual({ status: 'built', matches: 4 })
  })

  test('rebuilds when links change', async () => {
    const { bat, bwf } = fixtureInputs()
    await syncMatchDb({ bat: [bat], bwf: [bwf] }, { file, loadExtras: noExtras })
    const withLink = async () => ({ levels: {}, links: [{ batSlug: 'a', bwfSlug: 'b' }] })
    await expect(syncMatchDb({ bat: [bat], bwf: [bwf] }, { file, loadExtras: withLink })).resolves.toMatchObject({ status: 'built' })
  })

  test('rebuilds when birth data fills in', async () => {
    const { bat, bwf } = fixtureInputs()
    await syncMatchDb({ bat: [bat], bwf: [bwf] }, { file, loadExtras: noExtras })
    const withYear = async () => ({ levels: {}, links: [], batBirthYears: { 'T-BAT-1': { '1438': '2008' } }, bwfDobs: {} })
    await expect(syncMatchDb({ bat: [bat], bwf: [bwf] }, { file, loadExtras: withYear })).resolves.toMatchObject({ status: 'built' })
    await expect(syncMatchDb({ bat: [bat], bwf: [bwf] }, { file, loadExtras: withYear })).resolves.toEqual({ status: 'unchanged' })
    const withDob = async () => ({ levels: {}, links: [], batBirthYears: { 'T-BAT-1': { '1438': '2008' } }, bwfDobs: { b1: '2009-01-02' } })
    await expect(syncMatchDb({ bat: [bat], bwf: [bwf] }, { file, loadExtras: withDob })).resolves.toMatchObject({ status: 'built' })
  })

  test('force rebuilds', async () => {
    const { bat, bwf } = fixtureInputs()
    await syncMatchDb({ bat: [bat], bwf: [bwf] }, { file, loadExtras: noExtras })
    await expect(syncMatchDb({ bat: [bat], bwf: [bwf] }, { file, force: true, loadExtras: noExtras })).resolves.toMatchObject({ status: 'built' })
  })

  test('empty provider still builds', async () => {
    const { bwf } = fixtureInputs()
    await expect(syncMatchDb({ bat: [], bwf: [bwf] }, { file, loadExtras: noExtras })).resolves.toEqual({ status: 'built', matches: 1 })
    const db = new Database(file, { readonly: true })
    expect((db.prepare("SELECT count(*) n FROM matches WHERE provider = 'bat'").get() as { n: number }).n).toBe(0)
    db.close()
  })

  test('failure is contained and leaves the old db', async () => {
    const { bat, bwf } = fixtureInputs()
    await syncMatchDb({ bat: [bat], bwf: [bwf] }, { file, loadExtras: noExtras })
    const log = jest.spyOn(console, 'log').mockImplementation(() => {})
    ;(build.writeMatchDb as jest.Mock).mockImplementationOnce((tmp: string) => {
      fs.writeFileSync(tmp, 'partial')
      throw new Error('boom')
    })
    await expect(syncMatchDb({ bat: [bat], bwf: [bwf] }, { file, force: true, loadExtras: noExtras })).resolves.toEqual({ status: 'failed', error: 'boom' })
    expect(count(file)).toBe(3)
    expect(tmpFiles(dir)).toEqual([])
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/^\[match-db\] build failed err=boom/))
  })

  test('concurrent builds both finish and leave no temp files', async () => {
    const { bat, bwf } = fixtureInputs()
    const results = await Promise.all([
      syncMatchDb({ bat: [bat], bwf: [bwf] }, { file, force: true, loadExtras: noExtras }),
      syncMatchDb({ bat: [bat], bwf: [bwf] }, { file, force: true, loadExtras: noExtras }),
    ])
    expect(results.map(r => r.status)).toEqual(['built', 'built'])
    expect(count(file)).toBe(3)
    expect(tmpFiles(dir)).toEqual([])
  })

  test('removes stale temp files, keeps fresh ones', async () => {
    const stale = path.join(dir, 'batmatch.db.1-deadbeef.tmp')
    const fresh = path.join(dir, 'batmatch.db.2-cafebabe.tmp')
    fs.writeFileSync(stale, 'x'); fs.writeFileSync(fresh, 'x')
    const twoHoursAgo = new Date(Date.now() - 2 * 3600_000)
    fs.utimesSync(stale, twoHoursAgo, twoHoursAgo)
    const { bat, bwf } = fixtureInputs()
    await syncMatchDb({ bat: [bat], bwf: [bwf] }, { file, loadExtras: noExtras })
    expect(fs.existsSync(stale)).toBe(false)
    expect(fs.existsSync(fresh)).toBe(true)
  })
})
