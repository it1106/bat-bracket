# BatMatch LINE pilot

In DM mode, the webhook accepts `!bat ranking <category>` for BAT junior categories (`BS`, `GS`, `BD`, `GD`, `XD` with an age group, e.g. `BS U17`) and open categories (`MS`, `WS`, `MD`, `WD`, `XD`). It returns up to five entries, the board’s publication date, and a BatMatch link. A well-formed category without a published board gets an unavailable reply. In a DM the `!bat` prefix is optional (`ranking BS U17` or a plain question works); in a group it is required and other text stays unanswered. Group mode still accepts only `!bat ranking BS U15`; in `both` mode the allowed group gets every category. The read-only `get_ranking` MCP tool runs in-process against the local ranking cache; there is no public MCP endpoint or AI model.

## Both mode: DM plus the group

`LINE_PILOT_MODE=both` serves the allowed DM users (`LINE_ALLOWED_USER_ID`) and one group (`LINE_ALLOWED_GROUP_ID`) at once. Each half works only if its ID is set. Other groups and other users are ignored.

- **Free-form in the group.** Any member of the allowed group can ask `!bat <question>`, with the same limits as the DM. The 2-at-once limit is shared by the DM and the group. There is no per-person cap.
- **Replies quote the question**, so the group can see what each answer is for. LINE has no typing indicator in groups.
- **Memory is per member**, keyed by group and member and kept apart from DM memory. A member whose user ID LINE doesn't send gets answers without memory.
- **Getting the group ID.** Add the bot to the group. The log shows `[line-webhook] joined group <id>`: put that in `LINE_ALLOWED_GROUP_ID`, set `LINE_PILOT_MODE=both` and run `pm2 reload bat-bracket --update-env`. Only the group ID is logged, never the payload.
- The `[line-freeform]` log line says `"chat":"dm"` or `"chat":"group"`. It holds no user IDs, group IDs or text.

## Free-form questions

In DM mode (and in the allowed group in `both` mode), any other `!bat <question>` (in a DM, any other text, with or without `!bat`) (Thai or English) is answered by an LLM through an OpenAI-format API, OpenRouter by default. The model can call only the six read-only BatMatch MCP tools (`describe_schema`, `find_player`, `query`, `live_schedule`, `get_ranking`, `player_club`), which run in-process. It has no shell, files or network access of its own. `group` mode never reaches the LLM; in `both` mode only the allowed group does.

- **Settings** in the server's protected environment: `LLM_API_KEY`, `LLM_MODEL` (a tool-calling model id) and optionally `LLM_BASE_URL` (default `https://openrouter.ai/api/v1`). Free-form is off unless both the key and the model are set. Reload with `pm2 reload bat-bracket` after changing them.
- **How a question is answered.**
  - The webhook returns 200 at once and shows LINE's typing indicator.
  - It answers in the background with the LINE reply API (never push).
- **Limits.**
  - 10 model rounds, 45 s in total and 4,000 tokens per completion.
  - Tool results are cut at 12,000 characters, and replies at 1,800 characters plus a BatMatch link.
  - Questions are capped at 500 characters.
  - At most 2 questions run at once per PM2 worker; beyond that the bot replies "busy".
  - A failure or timeout gets a short Thai/English fallback.
- **Upcoming tournaments and points.** The database also holds `upcoming_tournaments` (BAT's calendar from badmintonthai.or.th, refreshed at most every 3 hours, with each tournament's level from its regulations) and `bat_points` (BAT ranking points by level, age group and round), so the bot can answer "which Level 2 events are next month" or "how many points does the BS U15 Level 2 winner get".
- **Players' clubs.** `player_club` answers ทีม / สังกัด / สโมสร with the club on the player's BAT profile, cached 7 days (`.cache/players/bat-current-club.json`, fetched through `/api/players/current-club`), then the other affiliations they entered under in the last 12 months by kind (school, province, university, country). The discovery tick also re-checks every BAT player active in the last 12 months every 14 days: at most 6 per tick, 5 s apart, around the clock (the 00:00–08:00 quiet window included), none while BAT is down or blocking (5xx, 403, 429), and a player whose lookup fails waits 14 days rather than being retried every tick. At most 2 club lookups run at once per worker. Steady state is about 530 players and roughly 530 BAT requests a day (one profile page each); the first pass costs two requests a player for about two weeks. When a re-check finds a different club than last time, the move is logged (`.cache/players/bat-club-changes.json`: old club, new club, when noticed, when the old one was last seen); `player_club` shows a player's moves and the match DB's `club_changes` table answers "who moved recently". Only moves since profile checks began (December 2026) are known, and the match DB keeps the result in `players.profile_club` (a change found overnight lands at the first rebuild after 08:00).
- **Logging.** One `[line-freeform]` line per question: model, rounds, tool names, duration, token counts, outcome, failed tool calls with a short reason, and how many remembered exchanges were used (`memory`). The question and reply text are never logged.
- **Unknown DM senders get their user ID.** In `dm` or `both` mode, anyone not on the list who messages the bot 1:1 gets one reply with their own LINE user ID and a line asking them to send it to the admin: that is how to collect IDs for `LINE_ALLOWED_USER_ID`. At most once per sender per 10 minutes per worker; never in groups or rooms; the ID is not logged; they get no answers until added.
- **Several DM users.** `LINE_ALLOWED_USER_ID` takes a comma-separated list of LINE user IDs (`U` + 32 hex digits). If any entry is malformed, DMs are off for everyone rather than half-working. Each user gets their own memory and typing indicator. The 2-at-once limit is shared by all of them and the group; there is no per-person cap, and every DM text is a model call. Reload with `pm2 reload bat-bracket --update-env` after changing the list.
- **Memory.** Each DM keeps its last 3 answered exchanges for 10 minutes, so follow-ups work. They live in `.cache/line-memory/` (next to the match database), one JSON file per chat, named by a SHA-256 hash of the LINE user ID. Fallback replies and tool results aren't kept, and fixed commands don't use memory. Deleting that folder clears it.
- **OpenRouter account.** In privacy settings, exclude providers that train on prompts.
- **Turn it off.** Clear `LLM_API_KEY` and reload.

## First smoke test: Ed only

1. Do not deploy or expose the route until the normal review/deployment approvals are in place and the ingress owner has verified the effective body-size limit and body-read deadline for `POST /api/line/webhook`. Use the production app's secret environment for `LINE_CHANNEL_SECRET` and `LINE_CHANNEL_ACCESS_TOKEN`. The app needs read access to `.cache/players/ranking-bat.json` (or `players/ranking-bat.json` beside `BATMATCH_DB` when overridden).
2. If Ed has access to the BatMatch Messaging API channel, have **Ed himself** sign in to LINE Developers Console with the LINE account he will use to send the test DM. In that channel's **Basic settings**, use **Your user ID**. This field identifies the signed-in account; another admin's value is not Ed's. Use the ID for the BatMatch channel's provider: LINE user IDs are provider-scoped and can differ for the same person across providers. Do not use a LINE handle, display name, or an ID from an unrelated provider. If this method is unavailable, leave replies disabled until the channel owner can verify Ed's ID through a separately approved identity flow under the same provider. Never enroll the first sender or turn on webhook body logging to discover an ID.
3. Through the authorized operator, put that one ID directly into the server's protected environment as `LINE_ALLOWED_USER_ID` and set `LINE_PILOT_MODE=dm`. Keep `LINE_ALLOWED_GROUP_ID` unset for this smoke test. Do not copy raw IDs, reply tokens, credentials, or payloads into Git, tickets, logs, or chat. Reload via the normal deployment process. DM mode never replies in groups or rooms, even if a group ID is left configured; a missing or invalid user ID does not fall back to group mode.
4. After approval, the authorized LINE channel operator sets `https://batmatch.app/api/line/webhook`, selects **Verify**, and enables **Use webhook**. Leave platform redelivery and built-in auto-replies off. Verification is a signed `POST`, not a browser `GET`.
5. Ed sends `!bat ranking BS U15` in a 1:1 chat with the Official Account and checks the reply and publication date against the leaderboard. Ordinary text and unsupported commands should get no reply, and a consenting second account sending the command should get only its own user ID back. HTTP 200 only acknowledges the webhook; it does not prove delivery.

## Later: separately approved group test

A real group test is deferred until after the DM smoke test, not waived. Agree on one test group and notify participants before enabling group replies. The authorized operator must obtain the ID for that specific group through a controlled, signature-verified LINE join event without logging or retaining the payload (if this cannot be done safely, leave group replies disabled). The old `LINE_LOG_GROUP_JOIN` flag is no longer read; every join logs only the group ID (see Both mode). Set `LINE_PILOT_MODE=group` and `LINE_ALLOWED_GROUP_ID` to the approved group in the protected environment, remove `LINE_ALLOWED_USER_ID`, and reload. Verify the command and silence on ordinary text and unsupported commands in the real group before any group rollout.

## Stop the pilot

Turn off **Use webhook**, or set `LINE_PILOT_MODE=disabled`, clear both allowlists, and reload. Do not simply unset the mode if a group allowlist may still be configured: an unset mode retains the original group-only behavior. Unrecognized modes send no replies. The handler uses LINE reply tokens only; deduplication is temporary and per worker, not a durable retry queue.

Official references: [LINE user IDs](https://developers.line.biz/en/docs/messaging-api/getting-user-ids/), [webhook setup](https://developers.line.biz/en/docs/messaging-api/building-bot/#setting-webhook-url), [group settings](https://developers.line.biz/en/docs/messaging-api/group-chats/), [signature verification](https://developers.line.biz/en/docs/messaging-api/verify-webhook-signature/).
