# BWF live scores — design

Date: 2026-12-09

## Intent

BWF tournaments show no live scores, and the reason turns out not to be a
missing feature. The client already connects, and the upstream feed already
answers. One field is read from the wrong place.

Probed during 0G.AI Singapore Junior International Series 2026
(`tournamentCode 02167364-0215-4B0E-B35D-FE584A54F7C4`, `tmtId 5866`) on
2026-12-09, `livescore.tournamentsoftware.com` returned live courts for that
GUID:

```
CID 1  N "0G.AI 1"  MID 216  E "BS U13"  R32  set 2 in progress 7–9
CID 2  N "0G.AI 4"  MID 219  E "BS U13"  R32
```

This makes those scores render. It is a one-field join fix plus the test
coverage to pin it, not new provider work.

This supersedes the non-goal "Live scores for BWF tournaments. The feed is
BAT's." in
[2026-12-08-live-cards-my-matches-design.md](2026-12-08-live-cards-my-matches-design.md).
That premise was wrong: the feed is TournamentSoftware's, and BWF tournament
codes are TournamentSoftware GUIDs.

## Goals

- A live BWF match on the schedule shows its score, set by set, exactly as a
  BAT one does.
- The Live tab counts and lists BWF matches on court.
- A BWF match that has just finished keeps its final score on screen until the
  schedule catches up, rather than reverting to a stale in-progress line (§3).
- BAT behaviour is bit-for-bit unchanged.
- No increase in `bwfbadminton.com` traffic.

## Non-goals

- `bwfProvider.getLiveScore()`. It throws `NotImplementedError` and is unused —
  the live path is the SignalR client, not the provider interface. Leave it.
- Court-name normalization that makes `"0G.AI 1"` and `"Court C1"` collapse to
  one key. See §2 for why the fallback is enough.
- Lowering `DAY_MATCHES_MEMO_TTL_MS`. See §3.
- BWF in My Matches. [`lib/myMatches.ts:109`](../../../lib/myMatches.ts) filters
  `provider !== 'bwf'`; lifting that is its own change and depends on this one
  landing first.
- Serving indicator. The feed's `SW1`/`SW2`/`SW` were not investigated.

## Anti-goals (a failure even if the feature works)

- A BWF player's score appearing on the wrong match. A silent empty Live tab is
  the current state and is survivable; a confidently wrong scoreline is not.
- Any new `bwfbadminton.com` request per live update.
- `teamIds()` growing a union of ID spaces (§1 explains the collision).

## 1. The fix: pick the ID field by provider

[`lib/live-score.ts:90`](../../../lib/live-score.ts) reads the wrong id:

```ts
return [t.P1ID, t.P2ID, t.P3ID]
```

`P1ID` is TournamentSoftware's internal per-tournament player id (`3823`,
`3839` in the probe). The BWF parser emits BWF member ids —
[`lib/providers/bwf/parsers.ts:158`](../../../lib/providers/bwf/parsers.ts),
`playerId: String(p.id ?? '')`. The two spaces never intersect, so the
player-overlap test in `matchLiveCourt` always fails, silently.

The feed also carries `P1MEMID`, and that **is** the BWF id. Verified against
`.cache/.../2026-12-07.json` for the same event:

| Feed | BWF day schedule |
|---|---|
| `P1MEMID "41864"` · `P1N "SU, You Ren"` | `playerId "41864"` · `"You Ren SU"` |
| `P1MEMID "49374"` · `P1N "TAN, Boon Jim"` | `playerId "49374"` · `"Boon Jim TAN"` |

### Doubles: both ID spaces are populated per player

Observed 2026-12-09 02:36 on CID 2 `"0G.AI 4"`, `E "GD U15"`, `MID 1124`, R16 —
a full untruncated frame:

| | `P1ID` / `P1MEMID` | `P2ID` / `P2MEMID` | `P3ID` / `P3MEMID` |
|---|---|---|---|
| `T1` | `3723` / `"41563"` (LIM Sarah Le En) | `3722` / `"37023"` (NG Faith) | `0` / `null` |
| `T2` | `3409` / `"10292"` (AMARA, Alisha Artha) | `3410` / `"36381"` (SUTANTO, Florence Alicia) | `0` / `null` |

So the partner's member id is exactly where you'd want it: `P2MEMID`, as a
string, alongside a populated `P2ID`. The per-provider switch needs no special
handling for doubles — `teamIds` simply returns two ids per side instead of one.

The three empty-value forms, confirmed across singles and doubles courts:

| Slot | `P*ID` | `P*MEMID` |
|---|---|---|
| Doubles partner, present | `3722` | `"37023"` |
| Singles (no partner) | `0` | `""` |
| Third slot, always unused here | `0` | `null` |

Hence the `0` / `""` / `null` filter above. A `String(null)` leak would produce
the literal `"null"` as a player id, which would then be matched against the
schedule — the filter runs before coercion, not after.

**Choose the field by provider. Do not union both.** `P1ID` values sit in the
3000s and BWF member ids share that range, so a union lets a BWF player's
member id collide with some *other* court's `P1ID` in the same event and
falsely join — the exact cross-event collision the `eventMatches` guard in
`matchLiveCourt` exists to prevent. That is the anti-goal above.

Shape:

- `RawTeam` gains `P1MEMID?: string; P2MEMID?: string; P3MEMID?: string`.
- `teamIds(t, idField: 'id' | 'memid')` returns one space or the other. Keep the
  `> 0` / non-empty filtering and `String()` coercion; `P*MEMID` arrives as a
  string already, `P*ID` as a number. **The filter must drop `0`, `""` and
  `null`** — see the doubles shape below.
- `normalizePayload(raw, idField)` threads it to both `teamIds` calls.
- `LiveScoreClient.connect(tournamentId, idField)` stores it and passes it at
  both `normalizePayload` call sites (the `m.R` join response and the
  `sendScoreboard` push).
- `useLiveScore(tournamentId, gateOpen, idField)`.

Caller: [`app/page.tsx:286`](../../../app/page.tsx). Note the ordering problem —
`selectedTournamentInfo` is defined at `:1413`, long after the `useLiveScore`
call at `:286`. Hoist that lookup (or add a small `useMemo` over `tournaments`)
above `:286` rather than duplicating the `find`.

Default `idField` to `'id'` so an unknown or absent provider behaves exactly as
today.

## 2. Court names don't match, and that's tolerable

`normalizeCourtName` strips non-alphanumerics and a leading `court`:

| Source | Value | Key |
|---|---|---|
| BWF day schedule | `"Court C1"` | `c1` |
| Feed `N` | `"0G.AI 1"` | `0gai1` |

So the court fast-path in `matchLiveCourt` misses for BWF, every time. The join
is carried entirely by the fallback scan, which is already there for BAT's
`court = "Now playing"` stub:

```
lib/live-score.ts — "Fallback: the schedule often reports court = 'Now playing'"
```

That fallback is guarded by player-id overlap **and** `eventMatches`. On the
probe both guards hold: feed `E "BS U13"` equals the BWF `draw` `"BS U13"`.
With §1 fixed, the fallback alone is sufficient.

Deliberately not normalizing court names, because any rule that collapses
`"0G.AI 1"` to `c1`-style keys would be guessing at a venue-prefix convention
observed on exactly one tournament. The fallback is O(courts) over a handful of
entries; it costs nothing.

Two consequences to accept:

- **Event-code naming is verified on Singapore only**, and the two failure
  cases of `eventMatches` go opposite ways:
  - Both sides non-blank but *different* → `false`. The court is rejected and
    that event shows nothing. A silent miss, acceptable per the anti-goals.
  - Either side *blank* → `true`. The event guard switches off entirely and the
    join rests on player id alone. That is the dangerous case: a player's
    unstarted doubles match can then pick up their live singles score, which is
    the wrong-score anti-goal. BWF's `draw` and the feed's `E` were both
    populated on the probe, but neither is guaranteed.

  So log both: a `[live-score]` debug line when a court has player-id overlap
  but is rejected on event, **and** when it is admitted with a blank `E` or
  blank `draw`. The next mismatch should be diagnosable from logs rather than
  another probe. If blank-`E` events turn out to be common, tightening
  `eventMatches` to require both sides for BWF is the follow-up — not done here,
  because it would change BAT behaviour too.
- The live court label comes from `live.courtName` via `splitAssignedCourt` in
  [`components/MatchSchedule.tsx`](../../../components/MatchSchedule.tsx), so
  BWF cards will read `"0G.AI 1"`. That is what the venue actually calls the
  court. Leave it.

### Not a gap: `LSC` is null

The feed sends `LSC: null` and `T1.P`/`T2.P` as `0` for this event, so
`CourtLive.current` is null and `team1Points`/`team2Points` are useless. Already
handled — `liveProgress()` at
[`components/MatchSchedule.tsx:72`](../../../components/MatchSchedule.tsx) falls
back to `setScores.find(s => s.winner === 0)`, and the renderer uses
`completedSets` + `currentT1`/`currentT2`, not the points fields. The
in-progress game (`7–9`, climbing between pushes) displays correctly with no
change.

## 3. Keep `DAY_MATCHES_MEMO_TTL_MS` at 5 minutes

[`lib/providers/bwf-provider.ts`](../../../lib/providers/bwf-provider.ts) memoizes
`getDayMatchesJson` and `getDrawsJson` for 5 minutes. Keep both.

The comment above them says "With no live scoring on BWF" — that premise is now
false, and the comment should be rewritten. **The TTL itself should not change.**
It is not merely a politeness throttle: BWF API calls run inside a primed
Playwright/Chromium page to get past Cloudflare
([`lib/providers/bwf/cf-context.ts`](../../../lib/providers/bwf/cf-context.ts)),
with a 15-minute browser recycle, a 30 s per-request timeout, and documented RSS
drift around 15 MB/min under tournament load. That path is simultaneously the
rate-limit/ban surface on `bwfbadminton.com` and the memory hazard behind the
OOM history in [`ecosystem.config.js`](../../../ecosystem.config.js). Each call
is expensive. Lowering this TTL is the one change in reach that would raise BWF
traffic.

**This change adds no `bwfbadminton.com` requests at all.** `liveGate`
([`app/page.tsx:285`](../../../app/page.tsx)) has no provider check, BWF parsers
set `nowPlaying`, and the completion-refetch effect at `:396` iterates the raw
`liveByCourt` map rather than the joined `liveGroups` — so BWF viewers already
open the socket and already fire `fresh=1` on every court change today. Checked:
`hasLiveData`/`liveMatchCount` only drive the Live tab and its badge (`:388`,
`:1747`, `:1758`), and the `matchLiveCourt` use at `:346` is inside a `useMemo`.
None starts a fetch or changes a poll interval. §1 changes a client-side join
only; production traffic already contains the worst case.

Existing guards in front of the Cloudflare path, outermost first:

| Guard | Effect |
|---|---|
| `publicFreshGate`, `PUBLIC_FRESH_EVERY_MS = 10_000`, keyed `tournament:date` | ≤6 fresh reads/min per day key, any number of viewers |
| `freshInFlight` | held-back viewers join the read already under way |
| `getDayMatchesJson` / `getDrawsJson` memos, 5 min, **no bypass parameter** | a `fresh=1` that wins the gate can still return a memo hit |
| `upstreamGate` / `UPSTREAM_LIMIT` | 180 per 60 s per address |

The memo ceiling is **per worker, not global**: `dayMatchesMemo` and `drawsMemo`
are module-level Maps rather than on `globalThis`, `ecosystem.config.js` sets
`instances: 2` in cluster mode, and `leader-lease` gates only the push watcher,
not BWF fetches. So roughly 12/hr per `(tournamentCode, date)` per worker, ~24/hr
across both, plus the same again for the draw list. `cf-context.ts` notes Next
can duplicate module state between the instrumentation and route chunks, which
could double it again. Still modest, and unchanged by this work.

### The cost: a result that is visible for ~30 s, then a stale row for ~5 min

An earlier draft of this spec assumed the completed court lingers in `CS` with
`W` non-zero, so the user would see the result until the schedule caught up.
**That is wrong.** Observed on 2026-12-09, twice independently — CID 2 (`GD U15`
doubles, `MID 1124`) and CID 6 (`GS U15`, `MID 930`). The court is *recycled*,
not dropped:

| | CID 2 | CID 6 | State |
|---|---|---|---|
| Final point played | 02:45:26 | 02:45:58 | `W: 0`, sets final |
| `W` goes non-zero | 02:45:58 (`W: 2`) | 02:46:14 (`W: 1`) | **result visible**, sets intact, same `MID` |
| `MID` → `-1` | 02:46:30 | — | `W: 0`, `SCS: []` — court being reassigned |
| `MID` → next match | 02:46:46 (`214`) | 02:47:02 (`1574`) | `W: 0`, `SCS: []`, then `0-0` |

So the result is on screen for roughly **32 s (CID 2) to 48 s (CID 6)**, and
then that court shows a *different match at 0–0*. The court never disappears
from `CS`.

Two consequences:

1. **The optimistic claim is dead.** After ~30–50 s the live view no longer
   holds the result, while the schedule may still be up to 5 minutes stale. In
   that gap the match row falls back to `m.scores` from the pre-completion
   scrape — an in-progress scoreline, no winner, no live marker. The result is
   briefly *lost* rather than merely late.
2. **`MID: -1` is a real interstitial**, and `normalizePayload` already handles
   it: `if (mid <= 0) continue` drops it. Keep that, and pin it with a test
   (§5) — it is now load-bearing, not incidental. Its side effect is useful:
   the court vanishes from `liveByCourt` at the `-1` transition, which is what
   trips the `!next.has(key)` completion branch at
   [`app/page.tsx:404`](../../../app/page.tsx) and fires the refetch.

The three rejected alternatives stand, for the reasons given:

- Lowering the TTL — raises traffic on the Cloudflare path.
- A memo-bypass parameter for completion refetches — reintroduces the
  per-viewer fan-out the memo exists to collapse, since every viewer sees the
  same completion.
- Writing the hub's final score into the schedule server-side — makes the
  client the source of truth for results, which the server never sees today.

### Decision: hold the completed scoreline client-side

**Decided.** When a court's `W` goes non-zero, keep
`{matchId, setScores, winner, playerIds, event, courtName}` client-side and go on
rendering it for that fixture until either a schedule refetch returns a `winner`
for it, or a **6-minute** ceiling expires (just past the 5-minute memo TTL, so
the normal case is always covered by the refetch rather than the timeout).

Display-only. Nothing is written to the server, the disk cache or the match DB,
so the "client as source of truth" objection above does not apply. The join
still requires player-id overlap **and** `eventMatches`, so the wrong-score
anti-goal is unaffected.

The alternative — accept the ~5-minute stale row — was rejected. It is not a
regression against today (BWF shows nothing at all now), but it means a row that
goes live, shows a final score for ~30 s, then reverts to an in-progress
scoreline with no winner for minutes. Holding the final is a much smaller change
than that is a confusing one.

Three constraints this puts on the implementation, all of them in §6/the plan:

1. **Held finals must not reach the completion-refetch effect** at
   [`app/page.tsx:396`](../../../app/page.tsx). That effect compares `matchId`
   per court key and treats any appearance or disappearance as a completion. If
   held entries share the live court map, every hold and eviction fires a
   spurious `fresh=1`. So `useLiveScore` returns live courts and held finals
   **separately**, the effect keeps using live courts only, and the rendering
   paths use a merged view.
2. **BAT stays bit-for-bit unchanged** (a Goal above). The hold is gated on
   provider alongside `idField`, off for BAT. Holding finals changes which rows
   appear in the Live tab, and that is not a change to make to BAT behaviour
   incidentally.
3. **A held final must not render as in-play.** It carries a flag so the live
   pulse/animation is suppressed and it reads as a just-finished result, not a
   match still on court.

## 4. The BAT payload shape is unverified

§1 rests on BAT schedule `playerId` equalling `P1ID`. That is an inference from
the fact that BAT live scores work today, not something observed.

No BAT event was live at probe time — all three BAT ids in
`.cache/live-schedule.json` returned an empty join (`{"I":"0"}`, no `CS`), while
the BWF GUID returned 2 `CS` frames on a re-run. So the control never ran.

**Re-probe during a live BAT event.** The probe protocol, to be committed as a
script under `scripts/` (§6) rather than left in a scratch directory:

1. `GET https://livescore.tournamentsoftware.com/signalr/negotiate` with
   `clientProtocol=1.5`, `connectionData=[{"name":"scoreboardHub"}]`,
   `VClientID` — take `ConnectionToken`.
2. Open `wss://livescore.tournamentsoftware.com/signalr/connect` with the same
   params plus `transport=webSockets` and the token.
3. On open, `GET /signalr/start` with the same params, then send
   `{"H":"scoreboardHub","M":"joinScoreboardNew","A":[tournamentCode],"I":0}`.
4. Read the `R` field of the reply, and `M[].A[0]` on `sendScoreboard` pushes.

Known trap: **judge success on the presence of `"CS"`, not on any message
arriving.** The first probe counted connection frames (`{"C":…}`, `{"G":…}`) as
data, which made three empty BAT joins look like successes. An empty join is
`{"I":"0"}` with no `CS`. Don't truncate frames either — that run capped output
at 2500 chars per frame, which is why no full payload was kept.

Confirm three things:

1. BAT schedule `playerId` values equal the feed's `P1ID`.
2. Whether BAT's feed also carries `P1MEMID`, and what it holds. If it carries a
   BAT member id that equals the schedule's `playerId`, `memid` may be the right
   field for *both* providers and the `idField` parameter can collapse — simpler,
   but only on evidence.
3. Whether BAT populates `LSC` and `T1.P`/`T2.P`. If BAT is also null/zero there,
   the §2 note is feed-wide rather than BWF-specific.

Until (1) is confirmed, default `idField` to `'id'` and treat BAT as untouched.

**This does not block the BWF fix.** With `idField` defaulting to `'id'`, the
BAT path is today's code byte for byte. The re-probe gates only two things: the
"collapse to `memid` for both providers" simplification in (2), and a BAT live
fixture for §5. Treat it as parallel work — waiting on a live BAT event could
cost the only live BWF window available for §6's verification.

## 5. Tests

**No captured fixture, and no fixture deadline.** An earlier draft made this a
time-boxed capture against the Singapore event. Dropped, for two reasons:

- The `fixtures/` convention in CLAUDE.md covers *scraped HTML* parsers. There
  is no live-score fixture for BAT either; `__tests__/live-score.test.ts`
  already builds SignalR payloads as inline objects
  (`normalizePayload({ S: 1, CS: [activeCourt] })`). Inline is the established
  pattern for this subsystem.
- The two shapes a stub could not have honestly faked are now observed and
  recorded in this spec: the doubles id layout (§1) and the completion
  lifecycle (§3). Tests can be written faithfully from those tables.

Commit the probe script (§6 step 1) so the next shape question is one command
rather than another investigation. That is worth more than a frozen frame.

Tests:

- `normalizePayload` with `idField: 'memid'` yields `playerIds` matching the BWF
  day-schedule `playerId`s; with `'id'`, the `P*ID` values.
- **Doubles**: a court with `P1ID 3723 / P1MEMID "41563"` and
  `P2ID 3722 / P2MEMID "37023"` per side yields two ids per team under each
  `idField`, and `P3ID 0 / P3MEMID null` contributes nothing.
- **Empty-value forms**: singles (`P2ID 0`, `P2MEMID ""`) and unused third slot
  (`P3ID 0`, `P3MEMID null`) are both dropped, and no `"null"` string ever
  reaches `playerIds`.
- **`MID: -1` is dropped**, per §3 — the interstitial reassignment frame must
  not produce a `CourtLive`. Load-bearing now, so assert it directly.
- **Completion lifecycle**, from §3's table: `W` going non-zero with `SCS`
  intact and the same `MID` keeps the court joinable; the following `MID: -1`
  frame removes it from the map, which is what the completion branch at
  `app/page.tsx:404` keys on.
- `matchLiveCourt` joins a BWF `MatchEntry` to its court **through the fallback
  path**, with `m.court = "Court C1"` and `live.courtName = "0G.AI 1"` — i.e. the
  test asserts the court key deliberately misses and the join still succeeds.
- The collision guard: a BWF match whose `playerId` equals another court's
  `P1ID`, same event, both unfinished, must **not** join. This is the regression
  test for the union mistake.
- `liveProgress` on an `LSC: null` payload returns the trailing `W: 0` set as
  `currentT1`/`currentT2`.
- Unchanged BAT behaviour against the existing BAT fixtures.

## 6. Order of work

1. Commit the probe as a `scripts/` script (§4). No longer time-critical — the
   shapes it was needed for are recorded in §1 and §3.
2. `teamIds` / `normalizePayload` / `LiveScoreClient` / `useLiveScore` thread
   `idField`; hoist the provider lookup above `app/page.tsx:286`.
3. Held finals (§3 decision): `useLiveScore` returns live courts and held
   finals separately; merged view for rendering, live courts only for the
   completion effect.
4. Tests (§5), including the collision guard, the `MID: -1` drop and the
   completion lifecycle.
5. Rewrite the stale "no live scoring on BWF" comments in `bwf-provider.ts`,
   leaving the TTLs alone and recording §3's reasoning there.
6. Debug logs for event-code rejection and blank-`E` admission (§2).
7. Verify against a live BWF event: a doubles court joins, and a completion
   behaves as §3's table says.

In parallel, not blocking: re-probe a live BAT event (§4) for a BAT comparison
and the possible `memid`-for-both simplification.
