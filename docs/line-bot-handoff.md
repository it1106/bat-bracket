# LINE bot handoff — 2026-12-10

**Status:** The LINE bot is live in production in a private chat with Ed only. It
answers `!bat ranking <category>` for any BAT board (PR #19). Free-form questions
answered by an LLM through **OpenRouter**, starting with DeepSeek, are built on
branch `feat/line-free-form` but not yet merged or deployed. That was Ed's
decision on 2026-12-10; it replaces the earlier Anthropic and OpenAI-key plans and
the idea of running Codex CLI on the server.
- Design: `docs/superpowers/specs/2026-12-10-line-bot-free-form-openrouter-design.md`
- Plan: `docs/superpowers/plans/2026-12-10-line-bot-free-form-openrouter.md`
- Operating notes: `docs/line-webhook.md`

This replaces the earlier handover that went through Kanban and Zeus. Ignore that
one: its Kanban cards and proxy-first plan no longer apply.

## What's live

| Item | State |
| --- | --- |
| Bot | LINE Official Account **BatMatch**, ID `@269xskzp`, chat mode `bot` |
| Webhook | `https://batmatch.app/api/line/webhook`. Verified and enabled in LINE Developers Console |
| Code | `app/api/line/webhook/route.ts`: PR #17 (`50a7a24`) and PR #19 (`4e72ff9`), deployed. Free-form (`lib/line/*`) is on `feat/line-free-form`, not deployed |
| Production env | `/root/app/.env.production` has `LINE_CHANNEL_SECRET`, `LINE_CHANNEL_ACCESS_TOKEN`, `LINE_PILOT_MODE=dm` and `LINE_ALLOWED_USER_ID` (Ed) |
| LINE OA response settings | Chat off, Greeting off, Webhooks on, Auto-response off |
| Tests | main: 283/283 suites, 3,203/3,203 tests pass, Jest exits 0 |

Ed confirmed it in the real chat: `!bat ranking BS U15` replied with the top five
and the 2026-12-08 publication date. `hello`, `!bat who are you`, a Thai question,
and `!bat ranking BS U17` got no reply. That is the intended behaviour.

Also merged today: PR #18 (`94bc198`), which removed an obsolete BWF bracket
snapshot so the full Jest run exits 0.

## How the webhook works today

- It checks the `x-line-signature` HMAC, caps the body at 256 KiB while reading
  it, and parses the payload with zod.
- `LINE_PILOT_MODE`:
  - `dm` replies only to the users in `LINE_ALLOWED_USER_ID` (comma-separated) in 1:1 chats.
  - `group` replies only in `LINE_ALLOWED_GROUP_ID`.
  - Any other value means no replies.
  - **If it is unset, the webhook behaves as `group`.**
- It matches the text exactly with `/^!bat[ \t]+ranking[ \t]+BS[ \t]+U15$/i`.
  Everything else is ignored.
- It builds an in-process MCP server with one fixed `get_ranking` call and never
  passes LINE text to MCP.
- It replies with the LINE reply API (free; no push quota). Duplicate events are
  filtered in memory, per PM2 worker.
- It sends the reply **before** returning 200 to LINE.

Unsigned POST to the webhook returns 401 when the secret is loaded, 503 when it is
missing, and 404 when the code isn't deployed.

## Next phase: what Ed asked for

1. **Fixed commands (no AI):** for example `!bat ranking <any category>`,
   `!bat player <name>` and `!bat schedule <name>`. Instant, free, predictable.
2. **Free-form questions via OpenRouter:** anything else after `!bat` (Thai or
   English, e.g. `!bat วริณ ปีนี้ชนะกี่ครั้ง`, "how many matches has Warin won
   this year?") goes to an LLM on OpenRouter with the BatMatch MCP tools.

### Facts that shape the build

- **Tools already exist.** `createBatmatchDbServer` in `mcp/batmatch-db/server.ts`
  exposes `describe_schema`, `find_player`, `query` (read-only SELECT/WITH),
  `live_schedule` and `get_ranking` (any category, BAT/BWF, a player's points,
  deductions, `as_of` projections). It can run in-process over
  `InMemoryTransport`, the same way the current route does.
- **No AI SDK yet.** OpenRouter speaks the OpenAI Chat Completions format, so
  use the `openai` npm package with a custom base URL. Keep it provider-neutral
  with three env vars in `/root/app/.env.production`:
  - `LLM_BASE_URL=https://openrouter.ai/api/v1`
  - `LLM_API_KEY` (an OpenRouter key)
  - `LLM_MODEL` (a DeepSeek model id that supports tool calling)

  Switching model or provider (e.g. to OpenAI directly) is then an env change and
  `pm2 reload`, with no code change. If `LLM_API_KEY` is unset, free-form is off.
- **OpenRouter settings.** In the OpenRouter account, exclude providers that
  train on prompts. Consider pinning fast providers for the chosen model, since
  speed differs between providers of the same model.
- **Model quality.** Cheaper models pick tools and write SQL less reliably.
  Test with real Thai and English questions before widening access.
- **Tool bridge.** The MCP server is private and in-process, so a hosted
  remote-MCP feature can't reach it. Expose each MCP tool to the model as a
  function tool (name, description and JSON schema taken from the MCP server's
  `listTools`), run each call through the in-process MCP client, and send the
  result back to the model. Cap the number of tool rounds.
- **Latency.** The model with tool calls takes roughly 5–20 s. The route should answer
  LINE with 200 at once and do the work afterwards. That is fine on the PM2
  host, but not on Vercel.
- **Reply token window.** LINE accepts a reply only for a limited time after each
  message. Keep using reply (not push) and put a time limit on the model that ends
  with a short fallback message.
- **Loading indicator.** In 1:1 chats, `POST /v2/bot/chat/loading/start` shows
  typing dots while the model works. It doesn't work in groups.
- **Memory.** Read `ecosystem.config.js` comments before adding anything heavy.
  The heap limits come from real OOM incidents.

### Who it's for (settled for now)

Free-form is DM-only for Ed in this phase. Group use is a later, separate
decision: it would need rate and cost limits per group and a check on reply
length.

## Suggested next steps

1. Review and merge branch `feat/line-free-form` (PR).
2. Deploy using DEPLOY.md (`git pull --ff-only && npm install && npm run build &&
   pm2 reload bat-bracket`, joined with `&&`).
   - Ed adds `LLM_BASE_URL`, `LLM_API_KEY` and `LLM_MODEL` to the server env himself.
   - Then Ed tests in the DM chat. Include one question that needs SQL
     (e.g. `!bat how many matches are in the database?`). Its `[line-freeform]`
     log line should list `query` with outcome `answered`. That is the first proof
     the SQL tool runs inside the Next build.

## References

- `docs/line-webhook.md`: rollout, group mode and how to stop the pilot
- `DEPLOY.md`: deploy steps and the Cloudflare cache hazard
- `CLAUDE.local.md` (untracked): host access details
- PRs: it1106/bat-bracket#17, it1106/bat-bracket#18
