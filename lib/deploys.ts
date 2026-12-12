import { execFileSync } from 'child_process'

// Deploys for the /bmstats timeline, read from the git reflog of the app's
// checkout: every `git pull` there is a deploy (DEPLOY.md), so the reflog
// already holds when each one happened and which commit it moved to. Read once
// per worker start; a later deploy restarts the workers and so re-reads it.
// Where there is no git checkout (Vercel) the list is empty.

export interface Deploy {
  /** When the commit was pulled, ISO 8601. */
  at: string
  /** Short hash of the commit deployed. */
  commit: string
  subject: string
}

/** Parses `git reflog --date=unix --format=%H|%gd|%gs|%s`: pulls only, at or
 *  after `sinceMs`, newest first (the reflog's own order). */
export function parseReflog(text: string, sinceMs: number): Deploy[] {
  const out: Deploy[] = []
  for (const line of text.split('\n')) {
    const [hash, selector, action, ...subject] = line.split('|')
    const at = Number(/^HEAD@\{(\d+)\}$/.exec(selector ?? '')?.[1]) * 1000
    if (!hash || !Number.isFinite(at) || !action?.startsWith('pull') || at < sinceMs) continue
    out.push({ at: new Date(at).toISOString(), commit: hash.slice(0, 7), subject: subject.join('|') })
  }
  return out
}

const DAYS_KEPT = 31
const g = globalThis as typeof globalThis & { __deploys?: Deploy[] }

export function getDeploys(): Deploy[] {
  if (!g.__deploys) {
    try {
      const text = execFileSync('git', ['reflog', '--date=unix', '--format=%H|%gd|%gs|%s', '-n', '500'], {
        cwd: process.cwd(), encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'],
      })
      g.__deploys = parseReflog(text, Date.now() - DAYS_KEPT * 86_400_000)
    } catch {
      g.__deploys = []
    }
  }
  return g.__deploys
}
