# CLAUDE.md

Guidance for Claude Code (claude.ai/code) working in this repository.

**Read [README.md](README.md) first** — it is current and covers the feature set,
stack, local development, environment variables, how scraping and caching work,
and the directory layout. [DEPLOY.md](DEPLOY.md) covers deploying, logs, caching
hazards and triage. This file holds only what those two don't.

## Commands

```bash
npm run dev            # Next dev server on :3000
npm test               # jest (282 test files)
npm run test:watch
npm run lint           # next lint
npm run build
npm run archive-done   # tsx scripts/archive-done.ts
```

`npm run dev` runs the instrumentation hook, so a local server does the same
~90 s cache pre-warm and background discovery against **live BAT** as production
does. Expect the first minute or two to be busy, and don't read that early
traffic as a bug.

## What this app is built on

Next.js (App Router) + React + Tailwind, TypeScript throughout. Data is
**scraped from third-party pages** — `bat.tournamentsoftware.com` for tournaments
and BWF for rankings — so there is no database of record. `lib/` holds the
scraping, caching and domain logic; responses land under `.cache/` as a tree of
per-concern directories (`.cache/brackets`, `.cache/days`, `.cache/full`,
`.cache/access-log`, …).

Because upstream HTML is the input, **tests run against saved fixtures** in
`fixtures/`, and `__tests__/` is where behaviour is pinned. When a scrape
changes, update the fixture alongside the parser rather than loosening the test.
`scripts/capture-bwf-fixtures.ts` captures new ones.

## Two deploy targets

Both are real; the app branches on `process.env.VERCEL` in
[instrumentation.ts](instrumentation.ts).

- **Self-hosted (primary).** PM2 process `bat-bracket` in cluster mode on a LAN
  host, fronted by Cloudflare. [ecosystem.config.js](ecosystem.config.js) carries
  the memory and heap reasoning in comments — read them before changing
  `max_memory_restart` or `--max-old-space-size`, as the current values are the
  result of real OOM incidents. Use `pm2 reload`, never `pm2 restart`.
- **Vercel.** [vercel.json](vercel.json) pins the `sin1` region and raises
  `maxDuration`/memory for the bracket and draws routes, which are the slow ones.

Host names, IP and login live in `CLAUDE.local.md`, which is **untracked**. Don't
copy its contents into tracked files or into chat.

## Conventions

- Feature work is written up before it is built: designs in `docs/specs/` and
  `docs/superpowers/specs/`, implementation plans in `docs/superpowers/plans/`
  (oldest first). Follow that pattern for anything non-trivial.
- Operational notes go in `docs/` (`docs/uptime-monitoring.md`,
  `docs/adding-bwf-tournaments.md`).
- `/bmstats` is the password-protected live status page — server status, cache
  sizes, upstream call counts, alert delivery.
- `mcp/batmatch-db/server.ts` is an MCP server exposing the match database.

## Boundaries

- `KBADashboard/` **no longer exists here.** It was a checkout of the retired
  KBAMobile project (the Flask app formerly at kbascore.com, which BATMatch
  superseded), moved to `../Archived/KBADashboard` on 2026-12-08. `.gitignore`
  still carries its entry, harmlessly. If you find references to it, they are
  stale — nothing in that project applies to this app.
- `CoreUI/` is a vendored third-party UI kit with its own README and licence.
- The app is explicitly **unofficial**, and the disclaimer and in-product wording
  that say so are deliberate. Keep them intact when touching those pages.
