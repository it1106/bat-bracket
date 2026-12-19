# Live on-court cards in My Matches — design

Date: 2026-12-08

## Intent

My Matches hides a followed player at the one moment someone is looking for
them. [`lib/myMatches.ts:36`](../../../lib/myMatches.ts) skips any match that
is `nowPlaying`, so when the player walks on court their card disappears and
the section falls back to their next match, or to nothing.

This makes an on-court match the first thing My Matches shows, with the score
where the score can be trusted, and leaves the player's next match in the
upcoming list where it belongs.

Follows themselves are covered by
[2026-12-08-follow-without-alerts-design.md](2026-12-08-follow-without-alerts-design.md),
which ships first.

## Goals

- A followed player on court shows a card headed **On court**, with the court
  when BAT publishes it.
- One card per match, not per player: two followed partners, or a followed
  player on each side, make one card with every followed name marked.
- The card stands on the schedule alone. A score is added only when a recent
  live update can be tied to that fixture without ambiguity, and is dropped
  again — card intact — when it goes stale or turns ambiguous.
- Live cards first, then the upcoming list. A player on court can also have
  their next match in the upcoming list.
- The card goes when the result is in.

## Non-goals

- Live scores for BWF tournaments. The feed is BAT's.
- Serving indicator, set-by-set detail, or a scoreboard inside the card. The
  card links to the scoreboard, which already has all of that.
- The server learning live scores. It does not see them today
  (`docs/superpowers/specs/2026-10-09-match-alerts-design.md`) and this does
  not change that.
- Changing the playing-order pills or the schedule page's own live handling,
  beyond the staleness fix in §3 that they share.

## Anti-goals (a failure even if the feature works)

- A score shown against the wrong match. Better no score than a wrong one.
- A frozen score that looks current. A number on screen is a claim that it is
  now.
- A card for a match that finished minutes ago.
- A socket per followed tournament left running in the background, or a
  socket opened for a tournament that has no live scoring at all.

## What exists to build on

- `nowPlaying` on a `MatchEntry` comes from the schedule scrape and is
  therefore **server-side and cross-tournament**: the landing page already has
  it for every followed match, through `readPlayerScheduleDay`.
- The live feed is a browser SignalR socket, one tournament at a time:
  `useLiveScore(tournamentId, gateOpen)`
  ([`lib/useLiveScore.ts`](../../../lib/useLiveScore.ts)), with
  `isLiveScoreAbsent` remembering a tournament that joined and produced no
  courts, and an 8-second probe that gives up.
- My Matches renders **only on the landing page**, where no tournament is
  selected ([`app/page.tsx:1968`](../../../app/page.tsx)). There
  `useLiveScore` is passed `null` and `liveGate` is computed from the
  selected tournament's groups, so today there is no live data where this
  feature has to live. "Use the existing live feed" means opening sockets the
  landing page has never opened.
- `matchLiveCourt` ([`lib/live-score.ts:33`](../../../lib/live-score.ts))
  already joins a schedule entry to a live court on court key, player-id
  overlap and event code — with a fallback that scans every court on
  player-id overlap alone, and an `eventMatches` that returns `true` when
  either event code is missing.

## Approaches considered, for the score

1. **On court only, never a score, on the landing page.** Costs nothing: the
   `nowPlaying` flag is already there. Delivers most of the value — the card
   stops vanishing — and none of the score.
2. **A socket for every tournament with a followed on-court match.** Full
   coverage, but on a phone following players at three concurrent tournaments
   that is three WebSockets, three negotiate round-trips and three 8-second
   probes, kept alive while the landing page is open.
3. **Up to two sockets, visible-tab only, gated on a followed on-court
   match** — *proposed*. One tournament is the overwhelmingly common case and
   gets its score. Beyond two, the extra tournaments' cards show On court
   without a score, which §3 already defines as a valid state, so there is no
   second code path to carry.

**For Ed to confirm:** approach 3, or start at approach 1 and add scores once
the cards themselves are proven?

## Design

### 1. Classifying a followed match

`collectDay` stops skipping `nowPlaying` and sorts what it finds into two:

- **live** — `nowPlaying` is set, and no winner, walkover or retirement.
- **upcoming** — none of those flags.
- Winner, walkover, retired: skipped, as today.

Live matches are keyed by the **match**, upcoming by the **player** as today:

```ts
const liveId = (t: TournamentInfo, day: MatchDay, m: MatchEntry) =>
  `${t.id.toUpperCase()}:${day.dateIso}:${scheduleMatchKey(m)}`
```

`scheduleMatchKey` is unique inside one tournament (draw number, draw, round,
player ids) but not across tournaments or days, hence the composition. It is
`id`, not `key`: `MyMatch.key` is the bare `scheduleMatchKey`, and §5's link
passes it as the `match` parameter, so overwriting it would break the
scoreboard link.

```ts
interface LiveMyMatch {
  id: string                  // liveId, for React and for de-duplication
  key: string                 // scheduleMatchKey, for the scoreboard link
  tournament: TournamentInfo
  day: MatchDay
  event: string
  round: string
  court: ReturnType<typeof splitAssignedCourt>
  /** Both sides as the schedule prints them. A live card is a match, so it
   *  has no `player` / `partner` / `opponent`: those are `MyMatch`'s, and
   *  they are written from one followed player's point of view. */
  side1: string[]
  side2: string[]
  /** Every followed name in this match, both sides. The card marks these. */
  followed: string[]
  live: LiveReading | null
}

/** What the card is allowed to print from the feed. Null until the join in
 *  §3 succeeds, and null again the moment it stops being trustworthy. */
interface LiveReading {
  setScores: { t1: number; t2: number }[]
  current: { t1: number; t2: number } | null
}
```

A followed player's live match is **excluded from the upcoming map**, so
nobody appears twice for the same fixture; their next match, if they have
one, is found as any upcoming match is.

`readTournament` keeps its `if (!remaining.size) break`, but a follow counts
as satisfied only when an **upcoming** match has been found for it. A live
sighting must not stop the scan, or the player on court today loses the next
match this design exists to keep. The existing assertion that tomorrow's day
is not fetched (`__tests__/myMatches.test.ts:64`) still holds, because that
player has an upcoming match today.

`loadMyMatches` returns `{ live, matches, incomplete }`, live sorted by day
then court number then key, so the order does not jump as scores arrive.

### 2. Getting the live feed where My Matches is

A new `useLiveScores(tournamentIds: string[])` holding one `LiveScoreClient`
per id, built out of what `useLiveScore` already does per tournament:
`isLiveScoreAbsent` skipped, visibility handling, forced re-handshake on
return to foreground, the 8-second probe.

`MyMatches` passes the tournament ids of the live matches it found, capped at
two, in the order §1 sorts them, and only while the document is visible. Ids
are compared as a sorted joined string so that a re-render with the same set
does not tear sockets down and build them up again.

`useLiveScore` is left in place for the schedule page and is refactored to
call `useLiveScores([id])`, so there is one implementation of the socket
lifecycle rather than two.

### 3. Freshness, and the join

**Freshness, and why not a timer.** `useLiveScore`'s `stop()` disconnects
without clearing the map, so after 60 seconds hidden, or a dead socket, the
last scores sit there looking current. The obvious fixes are both wrong:

- *Clear the map in `stop()`.* `onVisibility` calls `stop()` then `start()`
  on **every** return to the foreground, to force a fresh handshake past
  mobile socket suspension. Clearing there would blank the schedule page's
  scores and pills on every tab switch until the new handshake lands, which
  is worse than the problem.
- *A per-court age window.* `sendScoreboard` carries the **whole** board
  (`normalizePayload` reads `CS`, an array of every court), and `heartbeat`
  invocations are skipped without emitting
  ([`lib/live-score.ts:270`](../../../lib/live-score.ts)). So a timestamp
  taken in the `scoreboard` handler measures the last board push, not the
  last change on that court — and if the server only pushes on change, a
  tournament with one live court goes quiet for the 120-second interval
  between games and any window under that drops a perfectly good score.

Instead, trust follows the **socket**, which is already watched: the watchdog
closes it after 45 s of total silence, heartbeats included, and the state
falls to `reconnecting` or `disabled`. So:

- `useLiveScore` returns `{ courts, active }` instead of the bare map, where
  `active` is `state === 'active'`. Its four call sites in
  [`app/page.tsx`](../../../app/page.tsx) and the `liveByCourt` prop on
  `MatchSchedule` take the `courts` field; nothing else about them changes.
- A reading is trustworthy only while `active`. My Matches drops the score
  and keeps the On court card the moment it is not.
- The map is cleared when the client reaches `disabled`, and when the
  tournament or the gate changes, as today. It is **not** cleared on the
  foreground re-handshake, so the schedule page does not flicker.

**The join.** A new `matchLiveCourtStrict(match, map, candidates)` for My
Matches, beside the existing `matchLiveCourt`, which keeps its current rules
for the schedule page — there the context is one day's court groups and the
"Now playing" fallback is wanted.

Strict requires all of:

- the client for that tournament is `active`;
- `live.winner === 0`;
- at least one player id in common with the schedule entry;
- **both** event codes present and equal — not `eventMatches`'s "true when
  either is missing". Accepted trade: a tournament that publishes no event
  code on the feed or in the draw never shows a score in My Matches, only
  On court. The schedule page, which has the day's court groups to
  disambiguate with, keeps the looser rule;
- either the court keys match, or, where the schedule says "Now playing"
  rather than a court, the record matches **exactly one** of that player's
  unplayed matches in `candidates`. Two candidates match: no score.

The last rule is the "refers to another fixture" case. `matchLiveCourt`'s
fallback accepts any court sharing one id, and a `winner !== null` guard does
not cover a player's *listed later round* in the same draw — ids overlap, the
draw code is the same, and My Matches shows future matches, so the live R16
would pair with the listed QF.

A card with no usable reading shows **On court** and the court, nothing else.
A card whose reading has gone stale drops the score and returns to exactly
that state; the card does not move or flicker.

### 4. When the card goes

- `live.winner !== 0` — the feed says it is decided: the card goes at once,
  rather than waiting up to four minutes for the scrape to agree.
- A winner, walkover or retirement in the schedule: the match is no longer
  collected, so the next refresh drops it. `MyMatches` already refreshes every
  60 s and on becoming visible.
- The match stops being `nowPlaying` with no winner — BAT does this — the
  card moves back into the upcoming list on the next refresh.

### 5. The card

Above the upcoming grid, under its own **On court** heading. Reuses the
existing card shell; the right-hand column carries the court instead of the
date and time, and the score under it when there is one. Followed names are
bold on both sides; the rest of the match reads as it does now — event,
round, teams — and the whole card links to the scoreboard for that match,
the same `buildUrlSearch({ tournament, view: 'matches', day, match })` target
the upcoming cards use, which opens the match detail.

Thai and English, through `lib/i18n.ts` as everything else.

### 6. Tests

`__tests__/myMatches.test.ts`:

- A `nowPlaying` match for a followed player yields a live entry, not a
  skipped one. (This replaces the current assertion, which pins the skip.)
- Two followed players in one match: one live entry, both names in
  `followed`, on the right sides.
- A followed player with a live match today and another match tomorrow: one
  live entry and one upcoming entry, and tomorrow's day **is** fetched.
- A live match is absent from the upcoming map.
- Winner, walkover, retired: no live entry.
- Live entries ordered stably by day, court, key.

`__tests__/liveScoreStrict.test.ts` (new), against fixtures:

- Court key and event match, ids overlap, client `active`: the score is used.
- Same ids, same draw, a later unplayed round: no score.
- One event code missing: no score.
- Client `reconnecting` or `disabled`: no score, card intact.
- `live.winner !== 0`: no card.
- "Now playing" with one candidate: score. With two: no score.

`__tests__/useLiveScores.test.tsx` (new): one client per id; the same set
re-rendered does not reconnect; `isLiveScoreAbsent` tournaments skipped; the
cap at two; `active` false while `reconnecting`; the map surviving the
foreground re-handshake; the map cleared at `disabled`.

Existing live and playing-order tests are updated for the `{ courts, active }`
return shape — mechanically, and no assertion loosened.

Implementation follows TDD: each behaviour's test is written and seen to fail
first.

### 7. Files touched

| File | Change |
|---|---|
| `lib/myMatches.ts` | classify live / upcoming, `liveId`, `LiveMyMatch`, `followed` names, upcoming scan satisfied only by an upcoming match |
| `lib/live-score.ts` | `matchLiveCourtStrict` |
| `lib/useLiveScores.ts` | new — one client per tournament id, each with its `active`; `useLiveScore` refactored onto it |
| `lib/useLiveScore.ts` | returns `{ courts, active }`; clears at `disabled`, not on the foreground re-handshake |
| `components/MatchSchedule.tsx` | takes `liveByCourt` from the new return shape |
| `components/MyMatches.tsx` | On court section, the live card, the socket ids it asks for |
| `lib/i18n.ts` | On court heading and card labels, both languages |
| `app/page.tsx` | the four `useLiveScore` / `liveByCourt` sites take `courts`; the landing page needs no new props |
