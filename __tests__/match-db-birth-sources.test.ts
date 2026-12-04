import fs from 'fs'
import os from 'os'
import path from 'path'
import { __setBatPlayerRootForTesting, readBatBirthYears } from '@/lib/bat-player-cache'
import { __setDobRootForTesting, readKnownDobs } from '@/lib/bwf-player-dob-cache'

describe('birth data readers for the match DB', () => {
  let dir: string
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'birth-')) })
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

  test('readBatBirthYears returns the 4-digit year of cached profiles that have one', async () => {
    __setBatPlayerRootForTesting(dir)
    fs.writeFileSync(path.join(dir, 't-1.json'), JSON.stringify({ version: 1, players: {
      '10': { profile: { yob: '2011' }, ts: 1 },
      '11': { profile: { yob: '' }, ts: 1 },
      '12': { profile: { yob: 'Born 2009' }, ts: 1 },
    } }))
    await expect(readBatBirthYears('T-1')).resolves.toEqual({ '10': '2011', '12': '2009' })
    await expect(readBatBirthYears('missing')).resolves.toEqual({})
  })

  test('readKnownDobs skips players BWF has no DOB for', async () => {
    __setDobRootForTesting(dir)
    fs.writeFileSync(path.join(dir, 'bwf-player-dob.json'), JSON.stringify({ version: 1, players: {
      '1': { dob: '2008-04-05', ts: 1 }, '2': { dob: null, ts: 1 },
    } }))
    await expect(readKnownDobs()).resolves.toEqual({ '1': '2008-04-05' })
  })
})
