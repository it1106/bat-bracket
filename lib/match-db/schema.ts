import path from 'path'

/** Bump when tables/columns change, so the next sync rebuilds even if the
 *  match data itself is unchanged. */
export const MATCH_DB_SCHEMA_VERSION = 3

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
`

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
- Only finished matches (a winner, walkover or retirement) are stored, and the database is rebuilt at most hourly while tournaments are in play. For matches not played yet ("who does X play next", today's order of play) or played in the last hour, use the live_schedule tool; its players carry the same player_key, so look up past meetings here with it.
- players.birth_year (INTEGER) is known for most BAT and BWF players but not all: NULL means unknown, never 0. BAT gives a birth year only; players.dob (ISO YYYY-MM-DD) is the full date of birth, from BWF, and is NULL for most BAT-only players. A player linked to the other provider takes the missing value from there. player_matches carries birth_year too; age in a match ≈ CAST(substr(date, 1, 4) AS INTEGER) - birth_year (junior age groups count by year of birth, so this is the age that decides U11–U19 eligibility).`
