# Following a player without turning on alerts — design

Date: 2026-12-08

## Intent

Tapping the bell today does two things at once: it adds the player to this
device's follow list *and* it asks the browser for notification permission,
because the follow list **is** the push subscription record. Two consequences,
both bad:

- Someone who does not want notifications cannot use My Matches at all. The
  permission prompt stands between them and a feature that needs no push.
- Where push cannot work the bell is not even drawn:
  [`components/FollowButton.tsx:50`](../../../components/FollowButton.tsx)
  returns `null` for `status` `off` and `unsupported`, and the tap is refused
  for `needs-install` and `in-app-browser`. An iPhone that has not added
  BATMatch to the home screen — the commonest phone at a Thai tournament —
  gets no follow button and therefore no My Matches.

This splits the two. Following becomes local to the browser and immediate.
Match alerts become a separate opt-in per followed player, and the permission
prompt appears only there.

Live on-court cards in My Matches are a separate design,
[2026-12-08-live-cards-my-matches-design.md](2026-12-08-live-cards-my-matches-design.md).
This one ships first: it decides where follows live, which that one reads.

## Goals

- Tapping Follow saves the player in this browser at once, with no prompt, in
  every browser the site runs in — including those where push is impossible.
- A separate per-player **Match alerts** control, which is the only thing that
  asks for permission.
- A follow survives alerts being refused, blocked, unavailable, or switched
  back off.
- Everyone who already has alerts keeps them, at the tier they chose, without
  doing anything.
- Club follows and site news keep their own controls and behaviour.

## Non-goals

- Accounts, or syncing follows between devices. A follow stays this browser's.
- Changing what alerts say, when they fire, or the watcher
  (`lib/push/watcher.ts`), the decision (`lib/push/alerts.ts`) or the sender.
- Club follows gaining a no-alerts mode. A club is followed in order to be
  told; there is nothing else a club follow does.
- Removing the alert **tiers** (`full` / `result`). They stay as they are.

## Anti-goals (a failure even if the feature works)

- Anyone who has alerts today stops getting them, or has them silently
  re-tiered, or loses site news.
- An unfollowed player still generates alerts, because only one of the two
  stores was written.
- Turning alerts off deletes the follow.
- A permission prompt appears from anything other than a tap on the alerts
  control.

## Approaches considered

1. **A server follow list keyed by a device id of our own**, independent of
   the push endpoint. The cleanest model, and it would survive storage
   eviction (see §6). But it means a new identifier, a new store, a migration
   of every existing record, and the watcher learning to tell a follow that
   wants alerts from one that does not. Too much for the problem.
2. **A third tier, `off`.** Small on the surface — `tierOf()` gains a value —
   but the server record is created by `subscribe()`, so a follow with
   `tier: 'off'` still needs a push subscription, and the prompt is back.
3. **Local list is the follow; the server record holds only the follows that
   want alerts** — *chosen*. The watcher is untouched: the records it reads
   mean exactly what they mean today. Nothing on the server needs migrating.
   The cost is two stores to keep in step, which §2 pins down.

## Design

### 1. The local store

`localStorage`, key `batmatch.follows.v1`. A new key: the existing
`batmatch.localPlayerFollows` holds the dev-only shape with empty
`tournamentId` / `playerId`, which is not enough identity to raise a server
follow from (§3), and it is not worth a migration for a flag nobody but Ed
has ever set. The dev-only path in
[`lib/push/PushFollowsContext.tsx`](../../../lib/push/PushFollowsContext.tsx)
(`localFollowsEnabled`, `status: 'local'`, `NEXT_PUBLIC_LOCAL_PLAYER_FOLLOWS`)
is **deleted**: this is the real version of it.

```ts
/** A player this browser follows. Identity is whole, so that turning alerts
 *  on later can raise the server follow without going back to the page the
 *  bell was tapped on. */
interface LocalFollow {
  kind: 'player'
  /** '' for a player followed wherever they play, as on PlayerFollow. */
  tournamentId: string
  /** '' on a follow that names no tournament. */
  playerId: string
  /** nameToSlug(playerName); what an everywhere follow matches on. */
  slug?: string
  playerName: string
  addedAt: string
  /** The tier to use when alerts are switched on, and the one remembered
   *  from when they were last on. Not what is sent — a follow with alerts
   *  off sends nothing, because it has no server record. */
  tier: AlertTier
  /** Whether a server follow is meant to exist for this one. The server is
   *  authoritative; this is what the UI draws before `state()` answers, and
   *  what §2 reconciles against. */
  alerts: boolean
}
```

Cap: 200 players. Past it the tap is refused with the existing `followLimit`
note. The server's own 50-player cap is unchanged and is reached separately
(§4).

Writes are whole-list, as the dev path does today. A write that throws
(private mode, quota) leaves the in-memory list as it was and the tap reports
`followError`; nothing half-saves.

### 2. Reconciling the two stores

`PushFollowsProvider` holds one list for the UI: the union of the local store
and the server's, keyed by

```ts
const followKey = (f: PlayerFollow | LocalFollow) =>
  isEverywhere(f) ? `slug:${f.slug}` : `t:${f.tournamentId}:${f.playerId}`
```

A player may legitimately hold two entries — one pinned to a tournament from
before follows went everywhere, one not — exactly as `playerFollows()`
already returns `{ here, everywhere }`. The union does not merge them.

On load, after `client.state(endpoint)` answers:

1. **Mirror down.** Every player follow on the server record that the local
   store does not hold is written into it, with `alerts: true` and the
   server's tier. This is what keeps "turn alerts off" from deleting the
   follow for everyone who follows somebody today — without it, the first
   off-tap calls `unfollow` and the follow has nowhere left to live.
2. **Correct `alerts`.** The server is the authority on what sends; a record
   pruned at 60 days, or a subscription lost with the service worker, must
   not leave the UI claiming alerts are on. Three cases, and they have to be
   told apart, because `client.state()` answers `null` for a failed request
   *and* the route answers `200` with an empty list for an endpoint it has
   never heard of (`touchRecord` returns `null`, the route defaults to
   `{ follows: [], site: false }`):
   - **No subscription** (`currentSubscription()` is null) — nothing can be
     sending. Every local `alerts` is set to `false`.
   - **A `200`** — authoritative. Every local follow the record does not hold
     is set to `alerts: false`, whether the list came back empty or short.
   - **`null`** — the request failed. Nothing is changed, and the alerts
     switch is drawn from the local store with no claim either way. The next
     load reconciles.

   Today's provider returns early on both of the last two
   (`if (!live || !known) return`), which is why this has to be written out:
   the case the correction exists for is the case the current code skips.
3. Club follows and `site` are read and shown as today. They are never
   mirrored into the local store.

Where push is `off` or the environment is not `ok`, step 1 cannot run because
there is no endpoint to ask about. The local store is then shown as it is.
This is the right answer: no alert can fire for that device anyway.

### 3. Turning alerts on and off

`PushFollowsValue` gains:

```ts
/** Whether a server follow exists for this one, i.e. whether it sends. */
playerAlerts(follow: LocalFollow): boolean
setPlayerAlerts(follow: LocalFollow, on: boolean, tier?: AlertTier): Promise<FollowOutcome>
```

**On** is today's `follow()` path unchanged: `subscribe()` — which is where
the permission prompt happens, and the only place it happens —  then
`client.follow(sub, lang, target)` with the target built from the local
record's own fields, at `tier ?? follow.tier`. On `ok` the local record is
written with `alerts: true` and that tier. On `denied`, `dismissed`, `limit`
or `error` **the local record is not touched**: the follow stays, alerts stay
off, and the existing note says why.

**Off** is `client.unfollow(endpoint, target)` for both scopes the player
holds, then the local record is written with `alerts: false`, keeping `tier`
so that switching back on restores the choice rather than silently resetting
it to `full`. Switching off never calls `subscribe()`, the same rule
`setSiteNews(false)` already follows.

Site news is unaffected: `lib/push/store.ts:205` already keeps a device's
record when its last follow is removed but `site` is on, so turning alerts
off for the last followed player cannot cost someone their site news.

### 4. Unfollowing

`unfollow(target)` removes the local record **and**, if `alerts` was on, the
server follow — both scopes. Order matters: server first, local second, so a
failed network call leaves the follow visible and still removable rather than
gone from the list and still alerting.

### 5. What the controls look like

- **`FollowButton`** no longer returns `null` for any `status`. The bell is
  the follow, always drawn, and its tap only writes locally.
- The two tier chips under the bell become the **Match alerts** control: a
  switch (off / on) plus the two tier chips, shown only once the player is
  followed. Where the environment is not `ok` the switch is drawn disabled
  with the reason that `onClick` reports today — `followNeedsInstall`,
  `followInAppBrowser`, `followBlocked` for `permission === 'denied'` — so
  the message moves from the follow tap to the thing it is actually about.
  Where `status === 'off'` (no VAPID keys) the control is not drawn at all.
- **`FollowingList`** drops `if (push.status !== 'ok' && push.status !== 'local') return null`
  and lists local follows wherever they exist. Each player row gains the same
  alerts switch; the `tierOf` note it already prints stays, under the switch.
- **Analytics.** `player_followed` / `player_unfollowed` for the follow
  itself; the existing `match_alert_followed` / `match_alert_unfollowed` /
  `match_alert_blocked` keep their current meaning, which is now the alerts
  switch alone. The two counts diverging is the number this change exists to
  move.

### 6. Storage loss, and the one open question

Safari's Intelligent Tracking Prevention deletes **all** of a site's
script-writable storage — `localStorage` included — after seven days of
Safari use without interaction on the site. A web app added to the home
screen runs outside Safari, keeps its own counter and is effectively exempt.

So the device that most needs this feature is the device that loses it:
iPhone, Safari, not installed, which is precisely the `needs-install` case
where push is impossible. Between two weekend tournaments, follows made at
the first are gone by the second.

Worse, the installed app is reported to be **isolated from Safari's own
storage** rather than sharing it, so follows made in a Safari tab do not
travel into the home-screen app. The iPhone path then reads: follow three
players in Safari, tap Match alerts, be told to install, install, open the
app — and find an empty list. This is stated behaviour from WebKit's own
write-up rather than something measured here, so it wants ten minutes on a
real iPhone before anything is built on it.

Accepted for this version, with the note made honest: where
`status === 'needs-install'` the alerts control says that installing also
means making the follows again in the app. The follow is cheap to remake and
nothing is destroyed — but this is the second reason to want approach 1, not
just a nuisance.

**Open question for Ed, and the only one:** accept both of those — eviction
after a quiet week, and follows not carrying into the installed app — or
schedule approach 1, a server-side follow list keyed by an id of our own, as
the follow-up that makes follows durable and portable on iOS?

### 7. Tests

Extending what is there rather than adding a file:
`__tests__/PushFollowsContext.test.tsx` for the store and the reconciling,
`__tests__/FollowButton.test.tsx` and `__tests__/FollowingList.test.tsx` for
the controls, all three already using `lib/push/fake-client.ts`.

- Follow with `environment` `unsupported` / `needs-install` /
  `in-app-browser`: the follow is saved, `subscribe` is never called.
- Follow, then `setPlayerAlerts(on)` → `subscribe` called once, server follow
  created with the remembered tier.
- `setPlayerAlerts(on)` answered `denied` / `dismissed` / `limit`: the local
  follow survives, `alerts` stays false, the right note.
- `setPlayerAlerts(off)` never calls `subscribe`; the follow survives; `tier`
  is remembered across off → on.
- Load with a server record the local store does not know: mirrored down with
  `alerts: true`, and an off-tap afterwards leaves the follow in place.
- Load with a local `alerts: true` the server does not hold: corrected to
  false; with no subscription at all: corrected to false; with `state()`
  answering `null`: left alone.
- `permission === 'denied'` from the start: follow, remount the provider, the
  player is still followed. (The original brief's own check.)
- `unfollow` removes both sides; a failing server call leaves the row.
- A `here` and an `everywhere` follow on one player stay two rows.
- 200-player cap refuses with `followLimit`; a throwing `localStorage` leaves
  the list unchanged and reports `followError`.

`__tests__/api-push-routes.test.ts`, `lib/push/store.ts` tests,
`lib/push/alerts.ts` tests: unchanged, and that they are unchanged is the
point — nothing the watcher reads has moved.

`__tests__/myMatches.test.ts`: unchanged here. `followedPlayers` in
[`app/page.tsx:233`](../../../app/page.tsx) now derives from the union, so My
Matches gains local follows for free.

Implementation follows TDD: each behaviour's test is written and seen to fail
first.

### 8. Files touched

| File | Change |
|---|---|
| `lib/push/localFollows.ts` | new — `LocalFollow`, read / write / cap, `followKey` |
| `lib/push/PushFollowsContext.tsx` | the union, mirror-down, `playerAlerts`, `setPlayerAlerts`; dev-only local path deleted |
| `components/FollowButton.tsx` | always drawn; tap is local only; tier chips become the alerts control |
| `components/AlertsSwitch.tsx` | new — the per-player switch and its notes, shared by the button and the list |
| `components/FollowingList.tsx` | drawn for local follows; each row gains the switch |
| `lib/i18n.ts` | labels for the switch, and for "followed, alerts off" |
| `lib/analytics.ts` | `player_followed`, `player_unfollowed` |
| `components/FollowClubButton.tsx` | drops the `status === 'local'` guard with the rest of the dev path |
| `app/page.tsx` | `hasFollowing` (line 1700) no longer keys off `status === 'local'`; confirm `followedPlayers` picks up the union |
| `lib/i18n.ts` | `followLocalNote` removed with the dev path |
| `__tests__/PushFollowsContext.test.tsx`, `FollowButton.test.tsx`, `FollowingList.test.tsx`, `AlertBell.following.test.tsx` | extended, and the dev-path cases removed |
