# Current club from the BAT profile, fetched when asked

## Why

The bot answered "ธนานนท์ พิสฐศาสน์ อยู่ทีมอะไร" with ซาตี๋. His BAT profile
says บ้านทองหยอด: he has just moved there from ซาตี๋. Ed wants "ทีม", "สังกัด"
and "สโมสร" to mean the club on the player's BAT profile, and the database to
hold that latest value.

Today `players.club` is the club the player **entered under most often**
(`top(acc.clubs)` in `lib/match-db/build.ts`). The profile club is already
scraped (`parseGlobalProfileDetails` in `lib/scraper.ts`) and cached per
tournament in `.cache/players/bat-player/`, but a finished tournament's copy
is never refreshed, so a move never shows up.

## Goals

- When someone asks about a BAT player's team, club or affiliation, the bot
  answers with the club on their BAT profile as of at most 7 days ago, and
  mentions the entry club too when they differ ("สังกัด บ้านทองหยอด
  (ก่อนหน้านี้ลงในนาม ซาตี๋)").
- The match DB holds the latest known profile club for every BAT player active
  in the last 12 months, at most about a month old.
- A player enters different tournaments under different affiliations: country
  (Thailand), province (อุทัยธานี), school (รร.พิทักษ์ศิษย์วิทยา), university,
  or a club (ซาตี๋). The BAT profile always shows the **club** (สโมสร). The bot
  answers "ทีม / สังกัด / สโมสร" with the profile club first, then the other
  affiliations used in the last 12 months, by type:
  "สโมสร บ้านทองหยอด · โรงเรียน รร.พิทักษ์ศิษย์วิทยา · จังหวัด อุทัยธานี ·
  ทีมชาติไทย (ก่อนหน้านี้ลงในนาม ซาตี๋)". A question about one type ("เรียน
  โรงเรียนอะไร", "ติดทีมจังหวัดไหน") is answered from the latest entry of that
  type, with the tournament and date.

## Affiliation types

Entry names are classified by name alone (`classifyAffiliation`), stored as
`match_players.club_kind`:

- `country`: Thailand, THA, ไทย, ทีมชาติไทย (and other country names BAT uses).
- `province`: one of the 77 Thai provinces, bare or with จังหวัด / จ. in front.
- `school`: starts with รร. or โรงเรียน, or contains "school".
- `university`: starts with ม., มหาวิทยาลัย, มรภ. or มทร., or contains "university".
- `club`: anything else. These are only ever called "ลงในนาม" (entered as),
  never สโมสร: the club is the profile's.

## Non-goals

- No change to the website's player pages or leaderboards.
- BWF players: their "club" is a country; unchanged.

## Anti-goals

- More than one BAT request per question in the common case, or any request
  when the cached club is under 7 days old.
- Guessing: if the profile can't be fetched, say the entry club and that the
  profile couldn't be checked, never present the entry club as the profile club.

## Approaches

1. **Fetch when asked.** A new tool fetches one player's profile on demand
   and caches it for 7 days. Fresh for anyone asked about, almost no load on
   BAT; players nobody asks about keep a stale or empty value.
2. **Scheduled sweep.** Re-fetch every player active in the last 12 months
   about monthly. Whole DB fresh, but thousands of BAT requests a month and up
   to a month's lag after a move.

Ed chose **both**: 1 keeps answers fresh, 2 keeps the whole DB close behind.
3. **Use the latest cached per-tournament profile.** No new requests, but it
   would still say แบดมินตันซาตี๋ here: the cache predates the move. Rejected.

## Design

- **Find the profile.** `match_players` gains `player_id` (the BAT player id
  within that tournament; schema version 4 → 5). For a player key, the most
  recent `(tournament_id, player_id)` gives the tournament player page, whose
  link gives the global profile URL (`extractProfileUrl`). The URL is cached,
  so later refreshes are a single request.
- **Fetch.** A new app route `GET /api/players/current-club?slug=<player_key>`
  does the fetch through `batFetch` (same politeness as other BAT calls) and
  writes `.cache/players/bat-current-club.json`:
  `{ [player_key]: { club, profileUrl, fetchedAt } }`, atomically. Within 7 days
  it serves the cache without touching BAT. A failed fetch keeps the old entry.
- **Tool.** The MCP server gets `player_club` (`player`: name, nickname or
  player key). It resolves the player like `find_player`, calls the app route
  (as `get_ranking` does for ranking detail), and returns
  `{ name, profileClub, checkedAt, affiliations: [{ kind, name, lastPlayed, tournament }] }`
  (the latest entry of each kind in the last 12 months; `club`-kind ones are
  entry names, not the profile club). Its
  description tells the model that ทีม / สังกัด / สโมสร / team / club mean the
  profile club, and to mention a different recent entry club.
- **DB.** `players` gains `profile_club` and `profile_club_at`, filled at
  build from the cache file. The cache contents go into the source-version
  hash, so a newly fetched club triggers a rebuild like a new birth year does.
  `find_player` returns `profileClub` alongside `club`.

- **Monthly sweep.** On each discovery tick (every 15 min, around the clock — Ed asked for the quiet window too,
  leader worker only), after the existing work, refresh up to 6 players: BAT
  players with a match in the last 12 months whose cached club is missing or
  older than 14 days (Ed, 2026-12-11: clubs rarely change; was 30), oldest first,
  at most 6 per tick, one at a time with a 5 s gap, skipped while BAT is down
  or blocking (upstream-load review), through the
  same helper the route uses. 7,359 players are active now: about 245 a day,
  ~4 per tick, so 6 leaves slack. First pass costs 2 requests per player
  (tournament page + profile), later passes 1. A run of 3 consecutive
  failures stops the batch for that tick. A changed club triggers the DB
  rebuild through the source-version hash, as above.

## Left to the builder

- Exact tool wording, test fixtures (a saved global profile page), and where
  the route's helper lives.
