# BWF Live Scores Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make live scores render for BWF tournaments, and keep a just-finished BWF match's final score on screen until the schedule catches up.

**Architecture:** The live path is the SignalR client (`lib/live-score.ts` + `lib/useLiveScore.ts`), not the provider interface. Two changes: `teamIds()` picks its ID field per provider (`P*MEMID` for BWF, `P*ID` for BAT), and `useLiveScore` gains a second output — held finals — which the rendering paths merge in and the completion-refetch effect deliberately does not.

**Tech Stack:** TypeScript, React (App Router client components), Jest (`__tests__/`), no new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-09-bwf-live-scores-design.md`

## Global Constraints

- **BWF only. Do not touch BAT.** `idField` defaults to `'id'` and `holdFinals` defaults to `false`, so every BAT code path is today's code. Any task that changes BAT output has gone wrong — stop and re-read this constraint rather than "improving" BAT in passing. This also rules out collapsing `idField` to one value for both providers, however tempting the BAT payload turns out to look (Task 9).
- The shared code (`teamIds`, `normalizePayload`, `matchLiveCourt`, `useLiveScore`) is reached by both providers, so changes there must be **additive and defaulted off**. Only `app/page.tsx` decides a provider is BWF; nothing below it may branch on provider by itself.
- **No new `bwfbadminton.com` requests.** Nothing in this plan may add a fetch, change a poll interval, or touch `DAY_MATCHES_MEMO_TTL_MS` / `DRAWS_MEMO_TTL_MS`.
- Empty-ID forms, all three observed: `P*ID: 0`, `P*MEMID: ""`, `P*MEMID: null`. Filter **before** `String()` coercion — a `String(null)` leak puts the literal `"null"` into `playerIds`.
- `MID <= 0` must keep being dropped in `normalizePayload`. `MID: -1` is a real interstitial reassignment frame.
- Held finals are **display-only**. Nothing is written to the server, `.cache/`, or the match DB.
- Hold ceiling: **6 minutes** (just past the 5-minute memo TTL).
- Existing SignalR tests build payloads as inline objects (`__tests__/live-score.test.ts`). Follow that; do not add a `fixtures/` live-score file.

## Review Focus

1. **Held finals leaking into the completion-refetch effect** (`app/page.tsx:396`). It treats any court-key appearance or disappearance as a completion and fires `fresh=1`. If held entries reach it, every hold and eviction causes a spurious upstream-eligible refetch. → test in Task 5.
2. **Held finals leaking into `computePlayingOrder`** (`lib/playingOrder.ts:14`, via `isLiveMatch`). A held final would be ranked as still on court, reordering the schedule wrongly. → test in Task 5.
3. **ID-space collision.** `P*ID` values sit in the 3000s and BWF member ids share that range. A union of both spaces lets a BWF member id match another court's `P1ID` in the same event. → test in Task 2.
4. **Doubles.** Every court observed on 2026-12-09 except one was singles. Both ids per side must be collected. → test in Task 2.
5. **A held final rendering as in-play** — live pulse on a finished match. → test in Task 6.

---

### Task 1: Thread `idField` through the SignalR client

**Files:**
- Modify: `lib/live-score.ts` (`RawTeam`, `teamIds`, `normalizePayload`, `LiveScoreClient.connect`)

**Steps:**
- [ ] Add `P1MEMID?: string | null; P2MEMID?: string | null; P3MEMID?: string | null` to `RawTeam`.
- [ ] Add `export type LiveIdField = 'id' | 'memid'`.
- [ ] Change `teamIds(t: RawTeam | undefined, idField: LiveIdField = 'id'): string[]`:
  - `'id'` — today's behaviour exactly: `[P1ID, P2ID, P3ID]`, keep `typeof id === 'number' && id > 0`, then `String`.
  - `'memid'` — `[P1MEMID, P2MEMID, P3MEMID]`, filter `typeof v === 'string' && v.trim() !== ''`. Do not coerce `null`/`undefined`.
- [ ] `normalizePayload(raw: unknown, idField: LiveIdField = 'id')` — pass `idField` to both `teamIds` calls. Leave `if (mid <= 0) continue` as is.
- [ ] `LiveScoreClient.connect(tournamentId: string, idField: LiveIdField = 'id')` — store on the instance, use at both `normalizePayload` call sites (the `m.R` join response and the `sendScoreboard` push).

**Verification:**
- [ ] `npx tsc --noEmit` clean.
- [ ] `npm test -- live-score` — existing tests pass untouched (they omit `idField`, so they exercise the `'id'` default).

---

### Task 2: Tests for the ID switch, doubles, and the collision guard

**Files:**
- Modify: `__tests__/live-score.test.ts`

Payload values below are from the 2026-12-09 probe (spec §1), not invented.

**Steps:**
- [ ] `normalizePayload` with `idField: 'memid'` on a singles court (`P1ID 3823 / P1MEMID "41864"`) yields `playerIds: ['41864']`; with `'id'`, `['3823']`.
- [ ] Doubles court (`T1`: `P1ID 3723 / P1MEMID "41563"`, `P2ID 3722 / P2MEMID "37023"`; `P3ID 0 / P3MEMID null`) yields two ids per side under each `idField`, and never three.
- [ ] Empty forms: `P2ID 0` + `P2MEMID ""` contributes nothing; `P3MEMID: null` contributes nothing; assert `playerIds` contains no `'null'`, `''` or `'0'`.
- [ ] `MID: -1` with `SCS: []` produces no `CourtLive`.
- [ ] **Collision guard:** two courts in the same event, both `W: 0`. Court A is the BWF match's real court; court B's `P1ID` numerically equals the BWF match's `playerId`. With `idField: 'memid'`, `matchLiveCourt` must return court A, never court B. This is the regression test for the union mistake — it should fail if anyone unions the two ID spaces.

**Verification:**
- [ ] `npm test -- live-score` green.

---

### Task 3: BWF join through the fallback path

**Files:**
- Modify: `__tests__/live-score.test.ts`

**Steps:**
- [ ] A BWF `MatchEntry` with `court: 'Court C1'`, `draw: 'BS U13'`, `winner: null` and `playerId: '41864'` joins a court with `courtName: '0G.AI 1'`, `E: 'BS U13'`, `P1MEMID: '41864'`.
- [ ] Assert explicitly that the court keys differ — `normalizeCourtName('Court C1') === 'c1'` and `normalizeCourtName('0G.AI 1') === '0gai1'` — so the test documents that the fast path misses and the fallback carries the join.
- [ ] Event mismatch (`draw: 'BS U13'` vs `E: 'GS U15'`) returns `null` even with player-id overlap.
- [ ] Blank `E` with player-id overlap **does** join (today's `eventMatches` behaviour) — pin it so the §2 risk is visible in tests rather than only in prose.

**Verification:**
- [ ] `npm test -- live-score` green.

---

### Task 4: Held finals in `useLiveScore`

**Files:**
- Modify: `lib/useLiveScore.ts`
- Modify: `lib/live-score.ts` (add `heldFinal?: true` to `CourtLive`)

**Steps:**
- [ ] Add optional `heldFinal?: true` to `CourtLive`. Absent on live courts.
- [ ] Change the signature to `useLiveScore(tournamentId: string | null, gateOpen: boolean, opts?: { idField?: LiveIdField; holdFinals?: boolean })`, returning `{ courts: Map<string, CourtLive>; finals: Map<number, CourtLive> }` — `finals` keyed by `matchId`.
- [ ] In the `scoreboard` handler, when `holdFinals` is on: for each court with `winner !== 0` and `setScores.length > 0`, store a copy under `matchId` with `heldFinal: true` and a `heldAt` timestamp (keep `heldAt` outside `CourtLive`, in a parallel ref, so the public type stays clean).
- [ ] Evict a held final when: its `matchId` reappears as a live court (`winner === 0`), or `Date.now() - heldAt > 6 * 60_000`. Prune on every push.
- [ ] `holdFinals` off (default) → `finals` is always empty, and the `courts` map is byte-identical to today's return value.
- [ ] `disconnect()` / tournament change / `gateOpen` false clears both maps.

**Verification:**
- [ ] `npx tsc --noEmit` clean.
- [ ] `npm test -- useLiveScore` — update the existing tests for the new return shape; assert the default path produces an empty `finals`.

---

### Task 5: Wire `app/page.tsx` — merged for rendering, live-only for effects

**Files:**
- Modify: `app/page.tsx`

This is the task Review Focus 1 and 2 are about. Two consumers must **not** see held finals.

**Steps:**
- [ ] Hoist the provider lookup above the `useLiveScore` call. `selectedTournamentInfo` is currently defined at `:1413`, long after the call at `:286` — move it (or add a `useMemo` over `tournaments`) rather than duplicating the `find`.
- [ ] Call `useLiveScore(selectedTournament || null, liveGate, { idField: provider === 'bwf' ? 'memid' : 'id', holdFinals: provider === 'bwf' })`.
- [ ] Build `const liveView = useMemo(() => merge(courts, finals), [courts, finals])` — held finals keyed so they are only reachable by `matchLiveCourt`'s fallback scan, never by a court key.
- [ ] Use `liveView` at: `:290` (`liveGroups` filter), `:346` (`nextPlayerSchedule`), and the three `liveByCourt=` props at `:2016`, `:2051`, `:2078`.
- [ ] **Keep `courts` (live only) at `:399`** in the completion-refetch effect, and update its dependency array to `courts`, not the merged view. A held final appearing or being evicted must not fire `fresh=1`.
- [ ] Pass `heldFinals` to `MatchSchedule` as its own prop (Task 6 needs it separately from `liveByCourt`).

**Verification:**
- [ ] `npx tsc --noEmit` clean.
- [ ] New test: with `holdFinals` on, a court completing and then being recycled fires the completion refetch **exactly once** (on the `MID` change / court leaving `courts`), not again when the final is held or evicted.
- [ ] `npm test` — full suite, no regressions.

---

### Task 6: Render held finals without live styling

**Files:**
- Modify: `components/MatchSchedule.tsx`

**Steps:**
- [ ] Add `heldFinals?: Map<number, CourtLive>` to `Props` beside `liveByCourt` (`:53`).
- [ ] **`computePlayingOrder` at `:450` keeps receiving `liveByCourt` only.** `isLiveMatch` in `lib/playingOrder.ts:14` treats any `matchLiveCourt` hit as on-court; a held final there would reorder a finished match into the live position.
- [ ] At `:606`, resolve `live` against the merged view (live courts first, then held finals) so the final scoreline renders.
- [ ] When `live.heldFinal` is set: render the completed sets, suppress the live pulse/animation and the "live" marker, and do not show a current-game score. `liveProgress` already returns no `currentT1`/`currentT2` for a payload whose sets all have `winner !== 0`, so confirm rather than assume.
- [ ] Leave the court label logic alone — a held final still carries its `courtName`.

**Verification:**
- [ ] New test: a held final renders final sets, no live pulse, and is **not** ranked as on-court by playing order.
- [ ] `npm test -- MatchSchedule` green.

---

### Task 7: Commit the probe script

**Files:**
- Create: `scripts/probe-livescore.ts`

**Steps:**
- [ ] Port the probe: negotiate → ws connect → `start` → `joinScoreboardNew` → dump `R.CS` and `sendScoreboard` pushes.
- [ ] Take the tournament code as `argv[2]`, optional minutes as `argv[3]`.
- [ ] **Judge success on the presence of `"CS"`, not on any message arriving.** Connection frames (`{"C":…}`, `{"G":…}`) are not data; an empty join is `{"I":"0"}` with no `CS`. The first probe got this wrong and three empty BAT joins looked like successes.
- [ ] Do not truncate frames.
- [ ] Log court transitions: `W` 0 → non-zero, `MID` change, court gone from `CS`.

**Verification:**
- [ ] `npx tsx scripts/probe-livescore.ts <code> 1` runs and reports frame counts.

---

### Task 8: Comments, logs, and verification against a live event

**Files:**
- Modify: `lib/providers/bwf-provider.ts`
- Modify: `lib/live-score.ts`

**Steps:**
- [ ] Rewrite the two stale comments asserting "no live scoring on BWF" (above `DRAW_DATA_MEMO_TTL_MS` and `DAY_MATCHES_MEMO_TTL_MS`). **Leave both TTLs at 5 minutes** and record why: they guard the Chromium Cloudflare-bypass path in `lib/providers/bwf/cf-context.ts`, which is both the rate-limit surface and the memory hazard behind the OOM history.
- [ ] Add a `[live-score]` debug log when a court has player-id overlap but is rejected on event, **and** when one is admitted with a blank `E` or blank `draw` (spec §2 — the blank case switches the event guard off).
- [ ] Verify against a live BWF event: a doubles court joins; a completion holds its final score; the schedule refetch replaces it with a confirmed winner; no spurious `fresh=1`.

**Verification:**
- [ ] `npm run lint` and `npm test` clean.
- [ ] Observed on a live event, not inferred.

---

### Task 9 (parallel, non-blocking): BAT payload comparison

Not a dependency — `idField` defaults to `'id'`, so BAT is untouched until this is answered.

**Steps:**
- [ ] During a live BAT event, run `scripts/probe-livescore.ts` against a BAT tournament code.
- [ ] Confirm BAT schedule `playerId` values equal the feed's `P1ID`.
- [ ] Record whether BAT carries `P1MEMID` and what it holds — **as a note only**. Do not change BAT's `idField`, and do not collapse the parameter, even if `memid` looks viable for both. BAT is out of scope for this work (see Global Constraints); any such simplification is a separate decision for a later spec.
- [ ] Record whether BAT populates `LSC` and `T1.P`/`T2.P`. If BAT is also null/zero, the spec's "`LSC` is null" note is feed-wide, not BWF-specific.
