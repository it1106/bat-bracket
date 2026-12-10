# LINE bot: free-form questions through OpenRouter — design

Status: draft for Ed's approval, 2026-12-10.

## Intent

In the BatMatch LINE bot, Ed wants to ask BatMatch anything after `!bat`, in
Thai or English, for example `!bat วริณ ปีนี้ชนะกี่ครั้ง` ("how many matches has
Warin won this year?"). The answer should come from BatMatch's own data through
the existing MCP tools. Fixed commands such as `!bat ranking BS U17` keep working
exactly as they do now (PR #19).

## Goals

- Any `!bat …` message that isn't a fixed command goes to an LLM on OpenRouter,
  which can call the BatMatch MCP tools and replies in the chat.
- Provider and model are settings, not code.
- Start with a DeepSeek model.

## Non-goals

- New fixed commands (`!bat player`, `!bat schedule`). The LLM covers those
  questions. If a common question turns out slow or unreliable, it can become a
  fixed command later.
- Group chats. Free-form stays in DM mode. Groups keep `!bat ranking BS U15` only.
- Conversation memory. Each question stands alone.

## Anti-goals (a failure even if it works)

- The model can reach anything other than the five read-only MCP tools: no shell,
  no files, no secrets, no writes.
- A slow or broken LLM slows down batmatch.app or the fixed commands.
- Answers that invent numbers instead of saying the data doesn't have them.

## Constraints

- **Allowlist.** Same as today: DM mode, `LINE_ALLOWED_USER_ID` only. The
  signature check and 256 KiB body cap stay as they are.
- **Reply API.** Reply tokens are free but only valid for a limited time, so the
  whole LLM run has a time limit.
- **Production.** Runs on the PM2 host. Memory limits in `ecosystem.config.js`
  stand.

## Approaches considered

1. **Codex CLI on the server, signed in with Ed's ChatGPT subscription.**
   - Not chosen. Codex is a shell-capable agent on a host where the app runs as
     root, so it could read secrets.
   - Subscription terms don't fit a bot other people may use.
   - Each answer starts a new agent run, which is slow.
2. **OpenAI or Anthropic API directly.** Works, but costs more per question.
   It remains available by changing settings only.
3. **OpenRouter with app-side tool calls (chosen by Ed).** Uses the OpenAI-format
   API via the `openai` package with a custom base URL. The app hands the model
   the MCP tool list, runs each tool call itself, and returns the result. The
   model only ever sees tool results, and DeepSeek is cheap.

## Design

- **Settings** in `/root/app/.env.production`:
  - `LLM_BASE_URL` (`https://openrouter.ai/api/v1`), `LLM_API_KEY` and
    `LLM_MODEL`.
  - If `LLM_API_KEY` or `LLM_MODEL` is missing, free-form is off and non-command
    text stays unanswered, as today.
- **Routing in the webhook.**
  1. Check the allowlist.
  2. If the text is a fixed command, answer it as today.
  3. Otherwise, if it starts with `!bat` followed by a question and the mode is
     `dm` with free-form enabled, it goes to the LLM.
  4. Anything else gets no reply.
- **Respond to LINE at once.** The webhook returns 200 right away. The LLM work
  runs after the response on the long-lived PM2 worker. In a DM, it calls LINE's
  loading-indicator API so typing dots show while the model works.
- **Tools.**
  - Build the full `createBatmatchDbServer` in-process: `describe_schema`,
    `find_player`, `query`, `live_schedule` and `get_ranking`.
  - Convert its `listTools` output into function tools for the model.
  - Run each call through the in-process MCP client.
  - SQL is already read-only: the DB is opened read-only with `query_only` on,
    SELECT/WITH only, a 5 s limit in a worker thread, and at most 500 rows.
- **Limits.**
  - At most 6 tool rounds.
  - Overall time limit of 45 s.
  - Each tool result is cut to a size cap before it goes to the model.
  - `max_tokens` on each completion.
  - On timeout or error, the bot replies with a short "couldn't answer that, try
    the website" message and a BatMatch link.
- **Prompt.** A system prompt covers:
  - What BatMatch is, and that it's unofficial.
  - Reply in the question's language, plain text (no Markdown), short.
  - Use the tools for any fact, and say so when the data doesn't have an answer.
  - Today's date.
  - A hint to call `describe_schema` before writing SQL.
- **Reply.** LINE text message, trimmed to a safe length, ending with a
  BatMatch link.
- **Logging.** One line per question: model, tool calls, duration, token counts
  and outcome. The question text and the reply aren't logged.

## Left to the builder

- Exact system prompt wording, the size caps and how replies are trimmed.
- Check that the `query` tool's worker thread starts inside the Next.js build.
  It has only run under `tsx` so far, and the current route uses `get_ranking`
  only.
- Tests with mocked LINE and LLM:
  - routing
  - the tool loop
  - the time limit and fallback
  - free-form off when the key is missing
  - groups never reaching the LLM
- Where the new code lives (suggest `lib/line/` for the LLM loop, keeping the
  route thin).
