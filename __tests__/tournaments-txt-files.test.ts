import fs from 'fs'
import path from 'path'
import os from 'os'
import { readTournamentsTxt } from '@/lib/tournaments-txt-files'

describe('readTournamentsTxt', () => {
  let root: string

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'txtfiles-'))
    fs.mkdirSync(path.join(root, 'public'))
  })

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true })
  })

  it('returns tournaments.txt alone when there is no archive folder', () => {
    fs.writeFileSync(path.join(root, 'public', 'tournaments.txt'), 'AAA Live\n')
    expect(readTournamentsTxt(root)).toBe('AAA Live\n')
  })

  it('appends every archive .txt file, in name order, after tournaments.txt', () => {
    fs.writeFileSync(path.join(root, 'public', 'tournaments.txt'), 'AAA Live')
    const dir = path.join(root, 'public', 'tournaments-archive')
    fs.mkdirSync(dir)
    fs.writeFileSync(path.join(dir, 'bwf-2026.txt'), '@bwf https://x/ [done]\n')
    fs.writeFileSync(path.join(dir, 'bat-2025.txt'), 'BBB Old [done]\n')
    fs.writeFileSync(path.join(dir, 'README.md'), 'not a list')
    expect(readTournamentsTxt(root).split('\n').filter(Boolean)).toEqual([
      'AAA Live',
      'BBB Old [done]',
      '@bwf https://x/ [done]',
    ])
  })

  it('throws when tournaments.txt itself is missing', () => {
    expect(() => readTournamentsTxt(root)).toThrow()
  })
})
