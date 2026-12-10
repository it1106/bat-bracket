import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { queryRunnerPath } from '@/lib/match-db/query'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'batmatch-runner-'))
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

test('uses the file beside the module when present', () => {
  const dir = path.join(root, 'beside')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'query-runner.cjs'), '')
  expect(queryRunnerPath(dir, path.join(root, 'elsewhere'))).toBe(path.join(dir, 'query-runner.cjs'))
})

test('falls back to the repo path when bundled', () => {
  const bundled = path.join(root, '.next', 'server', 'chunks')
  fs.mkdirSync(bundled, { recursive: true })
  expect(queryRunnerPath(bundled, root)).toBe(path.join(root, 'lib', 'match-db', 'query-runner.cjs'))
})
