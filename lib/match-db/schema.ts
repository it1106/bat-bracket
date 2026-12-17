import path from 'path'

/** Bump when tables/columns change, so the next sync rebuilds even if the
 *  match data itself is unchanged. */
export const MATCH_DB_SCHEMA_VERSION = 8

export function matchDbPath(): string {
  return process.env.BATMATCH_DB || path.join(process.cwd(), '.cache', 'batmatch.db')
}

const MINE = `(CASE WHEN mp.side = 1 THEN s.side1_points ELSE s.side2_points END)`
const THEIRS = `(CASE WHEN mp.side = 1 THEN s.side2_points ELSE s.side1_points END)`

export const SCHEMA_SQL = `
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);

CREATE TABLE tournaments (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  name TEXT,
  start_date TEXT,
  level INTEGER
);

CREATE TABLE players (
  provider TEXT NOT NULL,
  player_key TEXT NOT NULL,
  display_name TEXT,
  club TEXT,
  country TEXT,
  linked_key TEXT,
  birth_year INTEGER,
  dob TEXT,
  profile_club TEXT,
  profile_club_at TEXT,
  PRIMARY KEY (provider, player_key)
);

CREATE TABLE matches (
  id INTEGER PRIMARY KEY,
  provider TEXT NOT NULL,
  tournament_id TEXT REFERENCES tournaments(id),
  event_name TEXT,
  draw TEXT,
  draw_num TEXT,
  discipline TEXT,
  age_group TEXT,
  round TEXT,
  date TEXT,
  scheduled_time TEXT,
  court TEXT,
  duration_min INTEGER,
  winner_side INTEGER,
  walkover INTEGER NOT NULL DEFAULT 0,
  retired INTEGER NOT NULL DEFAULT 0,
  sets_played INTEGER,
  points_per_set INTEGER,
  score_text TEXT
);

CREATE TABLE match_sets (
  match_id INTEGER NOT NULL REFERENCES matches(id),
  set_no INTEGER NOT NULL,
  side1_points INTEGER,
  side2_points INTEGER,
  winner_side INTEGER,
  PRIMARY KEY (match_id, set_no)
);

CREATE TABLE match_players (
  match_id INTEGER NOT NULL REFERENCES matches(id),
  side INTEGER NOT NULL,
  position INTEGER NOT NULL,
  provider TEXT NOT NULL,
  player_key TEXT NOT NULL,
  name TEXT,
  seed TEXT,
  club TEXT,
  country TEXT,
  player_id TEXT,
  club_kind TEXT,
  PRIMARY KEY (match_id, side, position)
);

CREATE INDEX idx_match_players_key ON match_players(provider, player_key);
CREATE INDEX idx_matches_tournament ON matches(tournament_id);
CREATE INDEX idx_matches_date ON matches(date);
CREATE INDEX idx_matches_event ON matches(event_name);

CREATE VIEW player_matches AS
SELECT
  mp.player_key,
  mp.provider,
  mp.name AS player_name,
  m.id AS match_id,
  m.tournament_id,
  t.name AS tournament_name,
  m.date,
  m.event_name,
  m.discipline,
  m.age_group,
  m.round,
  CASE WHEN m.winner_side = mp.side THEN 1 ELSE 0 END AS won,
  m.walkover,
  m.retired,
  (SELECT group_concat(o.name, ' / ') FROM match_players o
     WHERE o.match_id = m.id AND o.side = mp.side AND o.position <> mp.position) AS partner_names,
  (SELECT group_concat(o.name, ' / ') FROM match_players o
     WHERE o.match_id = m.id AND o.side <> mp.side) AS opponent_names,
  (SELECT group_concat(o.player_key, ' / ') FROM match_players o
     WHERE o.match_id = m.id AND o.side <> mp.side) AS opponent_keys,
  (SELECT count(*) FROM match_sets s
     WHERE s.match_id = m.id AND s.winner_side = mp.side) AS sets_won,
  (SELECT count(*) FROM match_sets s
     WHERE s.match_id = m.id AND s.winner_side <> mp.side) AS sets_lost,
  (SELECT coalesce(sum(${MINE}), 0) FROM match_sets s WHERE s.match_id = m.id) AS points_won,
  (SELECT coalesce(sum(${THEIRS}), 0) FROM match_sets s WHERE s.match_id = m.id) AS points_lost,
  m.duration_min,
  pl.birth_year
FROM match_players mp
JOIN matches m ON m.id = mp.match_id
LEFT JOIN tournaments t ON t.id = m.tournament_id
LEFT JOIN players pl ON pl.provider = mp.provider AND pl.player_key = mp.player_key;

CREATE TABLE club_changes (
  player_key TEXT NOT NULL,
  from_club TEXT,
  to_club TEXT,
  noticed_at TEXT NOT NULL,
  previous_check_at TEXT NOT NULL
);
CREATE INDEX club_changes_player ON club_changes (player_key);

CREATE TABLE entry_club_switches (
  player_key TEXT NOT NULL,
  from_club TEXT NOT NULL,
  to_club TEXT NOT NULL,
  last_as_from TEXT NOT NULL,
  last_tournament_as_from TEXT,
  first_as_to TEXT NOT NULL,
  first_tournament_as_to TEXT
);
CREATE INDEX entry_club_switches_player ON entry_club_switches (player_key);

CREATE TABLE upcoming_tournaments (
  name TEXT NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  venue TEXT,
  level INTEGER,
  tournament_id TEXT,
  url TEXT,
  entry_deadline TEXT,
  category TEXT
);

CREATE TABLE bat_points (
  level INTEGER NOT NULL,
  age_group TEXT NOT NULL,
  round TEXT NOT NULL,
  points INTEGER NOT NULL,
  PRIMARY KEY (level, age_group, round)
);
`

/** Upcoming BAT tournaments at a given level or higher (Level 1 is the
 *  highest), soonest first. Parameter: level. Quoted in SCHEMA_NOTES. */
export const UPCOMING_BY_LEVEL_SQL = `SELECT name, start_date, end_date, venue, level, entry_deadline
FROM upcoming_tournaments
WHERE level <= ?
ORDER BY start_date`

/** Upcoming events in one category, soonest first. Parameter: category
 *  ('BWF', 'BWF Jr.' or 'Others'). Quoted in SCHEMA_NOTES. */
export const UPCOMING_BY_CATEGORY_SQL = `SELECT name, start_date, end_date, venue, category, entry_deadline
FROM upcoming_tournaments
WHERE category = ?
ORDER BY start_date`

/** BAT ranking points for one finish. Parameters: level, age_group, round. */
export const POINTS_SQL = `SELECT points FROM bat_points WHERE level = ? AND age_group = ? AND round = ?`

/** Conventions the AI needs before writing SQL. Returned by describe_schema. */
/** Each of one player's matches with the oldest opponent's birth year
 *  (MIN = oldest). Parameters: provider, player_key. Quoted in SCHEMA_NOTES. */
export const OPPONENT_BIRTH_YEARS_SQL = `SELECT pm.match_id, pm.date, pm.discipline, pm.won, pm.walkover,
  MIN(p.birth_year) AS oldest_opponent_birth_year
FROM player_matches pm
JOIN match_players me ON me.match_id = pm.match_id AND me.provider = pm.provider AND me.player_key = pm.player_key
JOIN match_players o ON o.match_id = pm.match_id AND o.side <> me.side
LEFT JOIN players p ON p.provider = o.provider AND p.player_key = o.player_key
WHERE pm.provider = ? AND pm.player_key = ?
GROUP BY pm.match_id`

/** One player's losses, newest first, with opponents and score
 *  (score_text lives on matches, not player_matches). Parameters:
 *  provider, player_key. Quoted in SCHEMA_NOTES. */
export const LOSSES_SQL = `SELECT pm.date, pm.tournament_name, m.event_name, m.round, pm.opponent_names, m.score_text, m.walkover, m.retired
FROM player_matches pm
JOIN matches m ON m.id = pm.match_id
WHERE pm.provider = ? AND pm.player_key = ? AND pm.won = 0
ORDER BY pm.date DESC`

export const SCHEMA_NOTES = `BATMatch match database — conventions:
- provider: 'bat' = Badminton Association of Thailand (junior/national, names mostly Thai); 'bwf' = BWF international events. The same person can appear under both; players.linked_key holds their key on the other provider when known.
- player_key is the player's slug (also the /player/<slug> URL on batmatch.app). Names are often Thai: call find_player first to get the right key, then filter by provider + player_key. find_player also takes nicknames the site knows (e.g. "Ren").
- One row per match in matches; match_players has one row per player (side 1 or 2, position 0/1 for doubles partners); match_sets has the points per set.
- discipline: MS, WS, MD, WD, XD (BAT boys/girls events are mapped: BS->MS, GS->WS, BD->MD, GD->WD). age_group: 'U11', 'U13', 'U15', 'U17', 'U19' for junior events; NULL for open, veteran (e.g. 'MS30-34') and other events — event_name always has the full label.
- round: R256, R128, R64, R32, R16, QF, SF, Final, or RR (group / round-robin / unknown).
- date is ISO YYYY-MM-DD (match day); tournaments.start_date is the first day. duration_min may be NULL.
- winner_side is 1 or 2. walkover=1 means no play (no sets). retired=1 means a player retired; the last set may be incomplete.
- Scoring formats differ: matches.points_per_set is 21 (standard, capped at 30), 15 (many BAT junior events, up to 20-18 at deuce), 31 (a single game to 31, veterans' events) or NULL when the score is not points (e.g. a team tie's 3-2). match_sets.winner_side is the side that won that set, NULL when the set was not completed (cut short by a retirement) or the format is unknown. Count sets with winner_side, never by comparing points to 21.
- player_matches is a ready-made view: one row per player per match, with won (0/1), partner/opponent names, sets_won/sets_lost (completed sets only) and points_won/points_lost. Prefer it for player questions. Its birth_year is the player's own. opponent_keys and opponent_names are display text joined with " / ": do not split them in SQL.
- Opponents' birth years: join match_players for the other side to players. Pass long player keys as ? parameters instead of writing them into the SQL. Each of a player's matches with the oldest opponent's birth year (params: provider, player_key):
${OPPONENT_BIRTH_YEARS_SQL}
- Who beat a player: the score is matches.score_text (not a player_matches column). A player's losses, newest first (params: provider, player_key):
${LOSSES_SQL}
- upcoming_tournaments lists tournaments that have not finished yet, from the Badminton Association of Thailand's calendar (badmintonthai.or.th): name, start_date/end_date (ISO), venue, level (BAT level 1-6, 1 is the highest, from the BAT tournament page or else the event's own badmintonthai.or.th page; NULL when neither states one; a NULL level with a NULL category may still turn out to be any level; when no upcoming row has the asked level but some have NULL level and NULL category, never say there is no level 2 (or whichever level): say no upcoming level-2 event has been announced with a level yet (Thai: ยังไม่มีรายการ level 2 ที่ประกาศระดับแล้ว), and say how many upcoming events have no level yet, counting only rows where level and category are both NULL), category (set only when level is NULL, for events that are outside the BAT levels: 'BWF' = BWF senior international events such as Super 300, Super 500 and International Challenge; 'BWF Jr.' = BWF junior international events; 'Others' = the rest, such as regional qualifiers (คัดภาค) and multi-sport games; NULL when the event has a level or nothing is announced yet; say these events have no BAT level, not that their level is still to be announced), tournament_id (the BAT tournament id, NULL when the calendar has no link yet) and entry_deadline (ISO, the last day to apply; entries are closed when it is before today; NULL when the calendar shows no date, which does not say whether entries are open or closed: say the deadline is not known (Thai: ยังไม่ทราบวันปิดรับสมัคร), never guess one). It holds no matches or entries. It has only the events on that calendar, so its BWF rows are not the full BWF world calendar. Upcoming tournaments at level 2 or higher, soonest first (param: level):
${UPCOMING_BY_LEVEL_SQL}
  Upcoming events in a category, soonest first (param: 'BWF', 'BWF Jr.' or 'Others'; for all BWF events, junior included, use category IN ('BWF', 'BWF Jr.')):
${UPCOMING_BY_CATEGORY_SQL}
- bat_points is BAT's accumulated ranking-points table: points for a finish by level (1-6), age_group ('Open' for MS/WS/MD/WD/XD with no age; U19, U17, U15, U13, U11, U9) and round ('Winner', 'RunnerUp', 'SF', 'QF', 'R16', 'R32', 'R64', 'R128', 'R256'). Points are the same for every discipline in an age group (BS U15 and GD U15 share a row). E.g. the BS U15 Level 2 winner (params: 2, 'U15', 'Winner'):
${POINTS_SQL}
- Only finished matches (a winner, walkover or retirement) are stored, and the database is rebuilt at most hourly while tournaments are in play. For matches not played yet ("who does X play next", today's order of play) or played in the last hour, use the live_schedule tool; its players carry the same player_key, so look up past meetings here with it.
- players.club is the name the player entered under most often (any kind); players.profile_club is the club (สโมสร) on their BAT profile now (profile_club_at = when checked, NULL = not checked yet). "ทีม", "สังกัด", "สโมสร", team and club mean profile_club; for a fresh value use the player_club tool.
- entry_club_switches (BAT only) lists one-way switches in the club name a player entered tournaments under (club-kind entries only, so schools, provinces and countries are ignored): from_club until last_as_from (last_tournament_as_from), to_club from first_as_to (first_tournament_as_to); ISO dates. A switch the player later reversed (A → B → A) is not listed. It is evidence of a move from entries (ลงในนาม), dated to the tournaments either side, and covers all recorded history; club_changes is the profile-based record. Recent switches: SELECT pl.display_name, s.from_club, s.to_club, s.first_as_to FROM entry_club_switches s JOIN players pl ON pl.provider = 'bat' AND pl.player_key = s.player_key WHERE s.first_as_to >= ? ORDER BY s.first_as_to DESC
- club_changes records BAT players seen to move club (profile club): from_club → to_club (NULL = no club listed), noticed_at = when we saw the new club, previous_check_at = when the old one was last seen, so the move happened between the two (ISO times). It only holds moves since BatMatch began checking profiles (December 2026), at most 14 days apart. Join players ON players.provider = 'bat' AND players.player_key = club_changes.player_key for names. Recent moves: SELECT pl.display_name, c.from_club, c.to_club, c.noticed_at FROM club_changes c JOIN players pl ON pl.provider = 'bat' AND pl.player_key = c.player_key WHERE c.noticed_at >= ? ORDER BY c.noticed_at DESC
- match_players.club is the affiliation the player entered that tournament under; club_kind is country, province, school, university or club (club = an entry name, not necessarily their club). Latest school: filter club_kind = 'school', newest date first.
- players.birth_year (INTEGER) is known for most BAT and BWF players but not all: NULL means unknown, never 0. BAT gives a birth year only; players.dob (ISO YYYY-MM-DD) is the full date of birth, from BWF, and is NULL for most BAT-only players. A player linked to the other provider takes the missing value from there. player_matches carries birth_year too; age in a match ≈ CAST(substr(date, 1, 4) AS INTEGER) - birth_year (junior age groups count by year of birth, so this is the age that decides U11–U19 eligibility).`
