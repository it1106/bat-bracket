import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { memoryDir, readMemory, saveTurn } from '@/lib/line/memory'

let dir: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'batmatch-line-memory-')) })
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))
const files = () => fs.readdirSync(dir)

test('empty when nothing saved', () => {
  expect(readMemory('U1', { dir })).toEqual([])
})

test('saves and reads back a turn', () => {
  saveTurn('U1', 'q1', 'a1', { dir, now: 1000 })
  expect(readMemory('U1', { dir, now: 2000 })).toEqual([{ q: 'q1', a: 'a1', at: 1000 }])
})

test('keeps only the last three', () => {
  for (let i = 1; i <= 4; i++) saveTurn('U1', `q${i}`, `a${i}`, { dir, now: i })
  expect(readMemory('U1', { dir, now: 10 }).map(t => t.q)).toEqual(['q2', 'q3', 'q4'])
})

test('drops turns older than ten minutes', () => {
  saveTurn('U1', 'q', 'a', { dir, now: 0 })
  expect(readMemory('U1', { dir, now: 600_000 })).toHaveLength(1)
  expect(readMemory('U1', { dir, now: 600_001 })).toEqual([])
})

test('future timestamps are dropped', () => {
  saveTurn('U1', 'q', 'a', { dir, now: 0 })
  const [name] = files()
  fs.writeFileSync(path.join(dir, name), JSON.stringify({ turns: [{ q: 'q', a: 'a', at: 70_000 }] }))
  expect(readMemory('U1', { dir, now: 10_000 })).toEqual([])
})

test('cuts long text', () => {
  saveTurn('U1', 'q', 'x'.repeat(5000), { dir, now: 1 })
  expect(readMemory('U1', { dir, now: 2 })[0].a).toHaveLength(1800)
})

test('chats are separate', () => {
  saveTurn('U1', 'q', 'a', { dir, now: 1 })
  expect(readMemory('U2', { dir, now: 2 })).toEqual([])
})

test('file name and contents never hold the user ID', () => {
  saveTurn('Uabc123', 'q', 'a', { dir, now: 1 })
  for (const name of files()) {
    expect(name).not.toContain('Uabc123')
    expect(fs.readFileSync(path.join(dir, name), 'utf8')).not.toContain('Uabc123')
  }
})

test('corrupt file reads as empty and is replaced on save', () => {
  saveTurn('U1', 'q', 'a', { dir, now: 1 })
  const [name] = files()
  fs.writeFileSync(path.join(dir, name), '{not json')
  expect(readMemory('U1', { dir, now: 2 })).toEqual([])
  saveTurn('U1', 'q2', 'a2', { dir, now: 3 })
  expect(readMemory('U1', { dir, now: 4 })).toEqual([{ q: 'q2', a: 'a2', at: 3 }])
})

test('creates the folder on first save', () => {
  const nested = path.join(dir, 'a', 'b')
  saveTurn('U1', 'q', 'a', { dir: nested, now: 1 })
  expect(readMemory('U1', { dir: nested, now: 2 })).toHaveLength(1)
})

test('prunes other stale chats on save', () => {
  const old = path.join(dir, 'old.json')
  fs.writeFileSync(old, '{"turns":[]}')
  const past = new Date(Date.now() - 11 * 60_000)
  fs.utimesSync(old, past, past)
  saveTurn('U1', 'q', 'a', { dir })
  expect(fs.existsSync(old)).toBe(false)
  expect(readMemory('U1', { dir })).toHaveLength(1)
})

test('concurrent saves leave a valid file', async () => {
  await Promise.all(Array.from({ length: 20 }, (_, i) => Promise.resolve().then(() => saveTurn('U1', `q${i}`, 'a', { dir, now: i }))))
  const [name] = files().filter(f => f.endsWith('.json'))
  const parsed = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))
  expect(parsed.turns.length).toBeLessThanOrEqual(3)
  expect(files().filter(f => f.endsWith('.tmp'))).toEqual([])
})

test('memoryDir follows BATMATCH_DB', () => {
  const saved = process.env.BATMATCH_DB
  process.env.BATMATCH_DB = '/x/y/batmatch.db'
  try { expect(memoryDir()).toBe('/x/y/line-memory') } finally {
    if (saved === undefined) delete process.env.BATMATCH_DB; else process.env.BATMATCH_DB = saved
  }
})

test('a chat file is deleted once it has gone stale, without another save', () => {
  jest.useFakeTimers()
  try {
    saveTurn('U1', 'q', 'a', { dir })
    expect(files()).toHaveLength(1)
    jest.advanceTimersByTime(601_000)
    expect(files()).toEqual([])
  } finally { jest.useRealTimers() }
})

test('reading a chat whose turns have all expired deletes its file', () => {
  saveTurn('U1', 'q', 'a', { dir, now: 0 })
  expect(readMemory('U1', { dir, now: 600_001 })).toEqual([])
  expect(files()).toEqual([])
})

test('chat files are readable only by their owner', () => {
  saveTurn('U1', 'q', 'a', { dir, now: 1 })
  const [name] = files()
  expect(fs.statSync(path.join(dir, name)).mode & 0o777).toBe(0o600)
})

test('cutting a long answer keeps its trailing link', () => {
  const link = 'https://batmatch.app'
  saveTurn('U1', 'q', `${'x'.repeat(1810)}\n${link}`, { dir, now: 1 })
  const { a } = readMemory('U1', { dir, now: 2 })[0]
  expect(a).toHaveLength(1800)
  expect(a.endsWith(`\n${link}`)).toBe(true)
})

test('a short answer with a link is stored unchanged', () => {
  saveTurn('U1', 'q', 'short\nhttps://batmatch.app', { dir, now: 1 })
  expect(readMemory('U1', { dir, now: 2 })[0].a).toBe('short\nhttps://batmatch.app')
})
