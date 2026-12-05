# Adding a BWF tournament

Runbook for adding a BWF event so it appears in the tournament dropdown. The
happy path is one line; the rest of this doc exists because Cloudflare makes the
*auto-resolve* unreliable, and the workaround isn't obvious.

## TL;DR

```bash
# 1. add the event to the manual list (local checkout)
#    public/tournaments.txt:
#       @bwf https://bwfbadminton.com/tournament/<id>/<slug>/        # upcoming/active
#       @bwf https://bwfbadminton.com/tournament/<id>/<slug>/ [done] # finished
#    [done] is optional once an event ends: the dropdown flips it the day after
#    its last day (see "When an event shows as done").
#    Use the canonical tournament URL — drop any trailing /results/, /draws/, etc.

# 2. commit + deploy (see DEPLOY.md)
git push && ssh root@ezebat.lan "set -e; cd ~/app && git pull --ff-only && npm run build && pm2 reload bat-bracket"

# 3. seed the resolver cache (the part that otherwise hangs on Cloudflare)
ssh root@ezebat.lan "cd ~/app && node scripts/seed-bwf-tournament.cjs 'https://bwfbadminton.com/tournament/<id>/<slug>/' && pm2 reload bat-bracket"

# 4. verify
ssh root@ezebat.lan "curl -s http://localhost:3000/api/tournaments | grep -i '<part-of-name>'"
```

## How BWF events normally resolve

A `@bwf <url>` line in `public/tournaments.txt` carries no metadata. On each
`/api/tournaments` request the parser (`lib/tournaments-txt.ts`) looks the URL up
in the sidecar cache `public/bwf-cache.json`; if it's missing it fires
`resolveBwfUrl()` (`lib/providers/bwf/url-resolver-runtime.ts`) in the
background. That scrapes the page via headless Chromium, extracts
`mainTmtId` / `tournamentCode` / `tournamentSlug` / title / `token` plus the
dates, and writes the sidecar entry. Once cached, the event appears.

The sidecar is **keyed by the exact URL string** in `tournaments.txt`. Keep them
byte-identical (same trailing slash, no `/results/`).

## Why it often doesn't resolve on its own

bwfbadminton.com is behind Cloudflare. The app keeps a **long-lived** Chromium
context (15-min lifetime) and reuses it. That context frequently gets
**403-challenged on tournament pages**, and `fetchPageHtml()` has no 403
re-prime/retry (unlike `request()`), so it returns the challenge page →
`extractMetaFromPageHtml` returns null → log spam:

```
[bwf-resolve] could not extract meta from https://bwfbadminton.com/tournament/<id>/...
```

A brand-new event can sit unresolved for a long time this way. Symptoms:
the event is in `tournaments.txt` but never shows in the dropdown, and the URL
is **not** a key in `public/bwf-cache.json`.

A **fresh** headless-Chromium launch usually fares much better than the reused,
Cloudflare-tainted context — that's what the seed script exploits. But "every
time" (as this doc claimed until 12-Nov-2026) is too strong: on 12-Nov-2026,
within about ten minutes, three fresh launches got a clean 200 on tournament
pages and the next three got **403** on the same URLs. Treat a fresh launch as
*likely* 200, not guaranteed; the seed script's detail-API fallback is what makes
it reliable anyway (it resolved both 403 cases without a retry).

## The fix: seed the cache (`scripts/seed-bwf-tournament.cjs`)

Run it **on the prod server** (`ezebat.lan`) — that host has good Cloudflare
standing. A laptop/dev IP is challenged harder and may fail; the server gets 200.

```bash
ssh root@ezebat.lan
cd ~/app
node scripts/seed-bwf-tournament.cjs 'https://bwfbadminton.com/tournament/<id>/<slug>/'
pm2 reload bat-bracket   # REQUIRED: the running process caches the sidecar in
                         # memory and won't see a direct file write until restart
```

The script launches a throwaway browser, primes via `/calendar/`, fetches the
page, extracts the same fields the resolver would, backs up
`public/bwf-cache.json` (to `*.bak.<ts>`), writes the genuine entry, and prints
it — including a `resolved via:` line saying which path produced it. It mirrors
the resolver's own two paths, so it's a safe shortcut, not a hack.

### The two paths (and why the HTML one fails on upcoming events)

Like `resolveBwfUrl`, the script tries the page HTML first and falls back to the
`vue-tournament-detail` API (keyed by the tmtId in the URL). The fallback is
**not** just for Cloudflare — the name regex keys off a `|` in the `<title>`,
and the title's prefix depends on which tab the page lands on:

- `Tournament | <Name>` and `Results | <Name>` both parse fine.
- On 12-Nov-2026, tmtId 5774 (four days before its start, draws already
  published) served `Draw MD U15 - <Name>`. No pipe → `name` doesn't extract →
  the whole HTML path returns null, **even on a clean HTTP 200**, and only the
  detail API resolves it.

Don't read that as "upcoming events always need the fallback". One sample, and
`fixtures/bwf/tournament-page.html` cuts against the obvious rule: it was
captured 2026-05-14, five days before 5726's 05-19 start, and it *does* have a
pipe. The practical takeaway is just that the HTML path can fail on a 200 and
the fallback must exist — not that you can predict which events need it.

Do **not** "fix" the name regex by also splitting on ` - `: real event names
contain that (see the `เทศบาลนครนครสวรรค์ - OPEN CHAMPIONSHIP 2025` line in
`tournaments.txt`).

Before 12-Nov-2026 the script had no fallback and just died with
`could not extract field(s): name` on upcoming events — if you hit that on an
older checkout, that's why.

Pass the **same URL** you put in `tournaments.txt` (sidecar is keyed by exact
URL).

## Verify

```bash
# on the server
curl -s http://localhost:3000/api/tournaments | grep -i '<part-of-name>'
```

You want an entry with `"provider":"bwf"`, the real 36-char `tournamentCode` as
`id`, the name, and `startDateIso`. An upcoming event has no `done` field. It
gets one by itself after the event ends (see below).

Also check that the news pop-up announces the event:

```bash
curl -s http://localhost:3000/api/tournament-news | grep -i '<part-of-name>'
```

## When an event shows as done

You no longer need to add `[done]` by hand after an event ends, though doing
so is still fine and takes effect at once. There are two separate cut-offs:

| What | Done from | Where |
|---|---|---|
| The dropdown's `done` flag (`/api/tournaments`) | the day **after** the sidecar's `endDateIso`, Bangkok date | `bwfPastEndDate()` in `lib/providers/bwf/sidecar.ts`, used by `app/api/tournaments/route.ts` |
| Fetching, bracket/draw caching, the Chromium regime | the day after **that** (end date more than a day behind) | `bwfHasEnded()` in `lib/tournaments-registry.ts` |

For example, an event ending 6 Dec shows as done in the dropdown on 7 Dec. The
app keeps fetching it until 8 Dec. That extra day lets late results come in,
for example from an event in the Americas, whose final day runs into
Bangkok's next morning. Don't merge the two cut-offs into one. The registry's
`done` freezes draw caches for good, so moving it a day earlier can lock in a
bracket that is missing its final results.

The dropdown also flips an event to done when its pinned full schedule shows
every day past (`isAllPast`). The date rule exists for BWF events whose final
schedule never got cached, which used to stay "active" until someone marked
them `[done]`.

Both rules depend on `endDateIso` in `public/bwf-cache.json`. An entry with an
empty or missing end date never flips by date. Mark it `[done]` by hand, or
re-run the seed script to fill the date in.

## Archiving finished events

Lines marked `[done]` can be moved out of `public/tournaments.txt` into
`public/tournaments-archive/<bat|bwf>-<year>.txt` with:

```bash
npm run archive-done            # add -- --dry-run to preview
```

The archive files use the same format and are read together with
`tournaments.txt` (`lib/tournaments-txt-files.ts`), so archived events still
count for leaderboards and player pages. In the dropdown they appear under
"Show older events…", grouped by year and provider, once they are more than
30 days old. Run it locally, where the caches give each event's start date,
and commit the result.

## News pop-up: manually listed tournaments

The site's news pop-up (`components/AnnouncementPopup.tsx`, fed by
`/api/tournament-news`) announces a newly added tournament for 3 days
(`NEWS_WINDOW_MS`). It covers both auto-discovered BAT tournaments and anything
listed by hand in `tournaments.txt`, BWF lines included.

`tournaments.txt` has no dates, so `lib/manual-news.ts` records the first time
the site serves each entry in `.cache/manual-tournaments-seen.json`. The file
lives on the server and is not in Git. It maps each upper-case id to an ISO
time. In practice:

- **A BWF line counts from when it resolves**, i.e. when its sidecar entry
  exists and it appears in the dropdown, not when you commit it. Seeding the
  cache (step 3) is what triggers the announcement.
- **The first write was a silent baseline** (26-Nov-2026). Every entry listed
  then has an empty time and is never announced, so the deploy didn't announce
  the whole list. If the file is deleted, the next request takes a new
  baseline and everything listed at that moment goes quiet again.
- **To announce an entry that the baseline swallowed** (or to re-announce
  one), set its time on the server:
  ```bash
  ssh root@ezebat.lan "cd ~/app && sed -i 's/\"<ID>\": \"\"/\"<ID>\": \"<ISO time>\"/' .cache/manual-tournaments-seen.json"
  ```
  The time must be within the last 3 days. No reload is needed, because the
  route reads the file on each request.
- **What is never announced:** an entry that is denied or marked done, or that
  the discovery cycle already lists. A tournament discovery found is left to
  discovery's own `promotedAt` announcement, so nothing is announced twice.
- Each browser remembers the ids it has seen, so a visitor sees each
  announcement once.

## Heads-up: memory regime flips when a BWF event is active

The Chromium memory strategy is gated on "is there an **active (not-done)** BWF
tournament?" (`instrumentation.ts`). "Active" here is the registry's view, so it
lasts until two days after the event's last day, a day longer than the
dropdown shows it as active:

- **No active BWF** → the 5-min recycle heartbeat **closes Chromium entirely**
  (bwfbadminton.com ad/analytics JS leaks ~1 GB / 30 min if left open).
- **Active BWF** → Chromium stays **resident** and re-primes every 15 min.

So adding/seeding a live BWF event **turns the resident-Chromium leak regime back
on**. This is expected. It's bounded by the 15-min re-prime + 5-min heartbeat +
SIGKILL teardown; PM2's `max_memory_restart` (2000M) is only a backstop and does
**not** count Chromium child-process memory. If memory climbs and stays high,
check `ps -eo pid,rss,etime,comm | grep chrom` and confirm the recycle heartbeat
is firing (`grep bwf-recycle`/`bwf-cf` in the PM2 logs). The 22-Jun-2026 OOM was
a leader-gating bug in that heartbeat (since fixed — the tick is per-worker).

## Known structural fix (not yet done — deliberate)

Chromium exists **only** for the BWF Cloudflare bypass (`cf-context.ts` is the
sole `playwright-core` consumer). Cloudflare here uses **passive** TLS/JA3 +
HTTP-2 fingerprinting, which a TLS-impersonation HTTP client (`curl-impersonate`
/ `curl_cffi`) defeats with ~zero CPU and no browser — validated: it returned
200 + token from the calendar page and 200 JSON from the API host that
hard-403s plain `fetch`/`curl`.

Migrating the BWF transport to curl-impersonate would remove Chromium entirely
(killing the CPU **and** memory problems) and make this whole seed dance
unnecessary. Risks and why it's deferred:

- **No JS execution** — if Cloudflare escalates to an *active* challenge
  (JS/Turnstile), the BWF path breaks completely with no warning. Keep a
  fallback (Bright Data Web Unlocker, already configured — not standby Chromium,
  which rots).
- **Fingerprint drift** — pinned impersonation profiles need occasional bumps.
- **Native-binary deployment friction** (no pip/venv on the prod box).
- Validation so far is only ~a handful of requests; do a server-side canary
  before committing.

## Fixed 03-Jul-2026: vue-tournament-* endpoints moved POST → GET

BWF migrated the `vue-tournament-detail` / `vue-tournament-draws` /
`vue-tournament-draw-data` endpoints to **GET-only**; a POST now returns
**405 Method Not Allowed**. Because `bwfProvider.getDraws`/`getBracket`/
`getMatchesFull` catch and `return []`, every BWF bracket silently went blank
(the tournament still resolved and appeared in the list — only the draw/bracket
was empty). Symptom in the logs: `[bwf] getDraws failed: Error: BWF API 405 for
/api/vue-tournament-draws`.

Fix: `lib/providers/bwf/api-client.ts` now issues `GET` with the params in the
query string. The response envelope (`{ results: … }`) is unchanged, so the
parsers were untouched. Regression-guarded by `__tests__/bwf-api-client.test.ts`
(asserts GET + query string so a revert to POST fails CI). Verified on prod:
POST → 405, GET → 200 with real draw data.
