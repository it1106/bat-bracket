# LINE bot free-form questions via OpenRouter: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ed can send `!bat <any question>` in a 1:1 chat with the BatMatch LINE
bot and get an answer from an OpenRouter model that uses the BatMatch MCP tools.

**Architecture:**
- The webhook keeps its fixed commands.
- Any other `!bat …` text in DM mode is answered after the webhook has already
  returned 200: an OpenAI-format chat loop (`lib/line/free-form.ts`) calls the
  model, and the model's tool calls go through an in-process MCP client bridge
  (`lib/line/mcp-tools.ts`).
- Provider and model come from env (`lib/line/llm.ts`).

**Tech Stack:** Next.js 14 route handler (Node runtime, PM2), `openai` npm
package (^7) pointed at OpenRouter, `@modelcontextprotocol/sdk` in-memory
transport, better-sqlite3 (read-only), Jest.

**Spec:** `docs/superpowers/specs/2026-12-10-line-bot-free-form-openrouter-design.md`

## Global Constraints

- Free-form only in `LINE_PILOT_MODE=dm`, only for `LINE_ALLOWED_USER_ID`, only
  1:1 (`source.type === 'user'`). Group mode never reaches the LLM.
- Env: `LLM_BASE_URL` (default `https://openrouter.ai/api/v1`), `LLM_API_KEY`,
  `LLM_MODEL`. If the key or the model is missing, free-form is off and the
  text gets no reply.
- The model can reach only the five MCP tools: `describe_schema`,
  `find_player`, `query`, `live_schedule`, `get_ranking`.
- Limits: `MAX_ROUNDS = 6`, `FREE_FORM_TIMEOUT_MS = 45_000`,
  `TOOL_RESULT_MAX_CHARS = 12_000`, `MAX_TOKENS = 800` per completion,
  `REPLY_MAX_CHARS = 1_800`, `QUESTION_MAX_CHARS = 500`,
  `MAX_IN_FLIGHT = 2` per worker.
- The webhook returns 200 before any LLM work. Replies use the LINE reply API
  only, never push.
- Never log question or reply text. One log line per question:
  `[line-freeform] {"model","rounds","tools","ms","promptTokens","completionTokens","outcome"}`.
- Signature check, 256 KiB body cap, allowlist and event dedupe stay unchanged.
- Fallback text (exact):
  `ขออภัย ตอบคำถามนี้ไม่ได้ตอนนี้ / Sorry, I couldn't answer that right now. https://batmatch.app`
- Keep the "unofficial" wording: the system prompt says BatMatch is an
  unofficial mirror.

## Review Focus

1. `!bat` with nothing after it, or only spaces → no reply and no LLM call
   (Task 4 test `bare !bat is ignored`).
2. The model returns empty or whitespace-only content → fallback text, not an
   empty LINE message (Task 3 test `empty model answer falls back`).
3. A tool call with malformed JSON arguments or an unknown tool name → an error
   string goes back to the model. The loop continues and doesn't throw
   (Task 2 test `bad arguments return an error result`, Task 3 test
   `tool error is passed back to the model`).
4. A malformed fixed command such as `!bat ranking XYZ` → goes to the LLM in DM
   mode, not silence. A valid fixed command never reaches the LLM (Task 4 tests).
5. LINE rejects the reply because the token expired after a slow answer →
   logged with status, no unhandled rejection (Task 4 test
   `slow answer whose reply is rejected does not throw`).

---

### Task 1: Query runner resolvable inside the Next build

`RUNNER = path.join(__dirname, 'query-runner.cjs')` breaks once Next bundles
`lib/match-db/query.ts` into `.next/server/...`, because `__dirname` then points
into `.next`. Until now only `tsx` (the MCP stdio server) ran it.

**Files:**
- Modify: `lib/match-db/query.ts:33`
- Test: `__tests__/match-db-query-runner-path.test.ts` (new)

**Interfaces:**
- Produces: `export function queryRunnerPath(dir?: string, cwd?: string): string`,
  returning `path.join(dir, 'query-runner.cjs')` when that file exists, else
  `path.join(cwd, 'lib', 'match-db', 'query-runner.cjs')`. Defaults:
  `dir = __dirname`, `cwd = process.cwd()`.

- [ ] **Step 1: Write the failing tests.**
  - `uses the file beside the module when present`: tmp dir containing
    `query-runner.cjs` → returns that path.
  - `falls back to the repo path when bundled`: dir without the file,
    cwd = tmp root → returns `<root>/lib/match-db/query-runner.cjs`.
- [ ] **Step 2: Run them.** `npx jest __tests__/match-db-query-runner-path.test.ts`
  should FAIL with "queryRunnerPath is not a function".
- [ ] **Step 3: Implement `queryRunnerPath`.** Use it for `RUNNER`, resolved on
  each `startQueryRunner()` call, not at import.
- [ ] **Step 4: Run the tests again, plus `npx jest __tests__ -t query`.** Expected: PASS.
- [ ] **Step 5: Commit.** Message: `fix(match-db): find query runner from the Next build`.

### Task 2: MCP tool bridge

**Files:**
- Create: `lib/line/mcp-tools.ts`
- Test: `__tests__/line-mcp-tools.test.ts`

**Interfaces:**
- Consumes: `createBatmatchDbServer(reader, opts)` and `serverDbPath()` from
  `mcp/batmatch-db/server.ts`, `MatchDbReader` from `lib/match-db/query.ts`.
- Produces:
  ```ts
  import type { ChatCompletionTool } from 'openai/resources/chat/completions'
  export const TOOL_RESULT_MAX_CHARS = 12_000
  export type ToolBridge = {
    tools: ChatCompletionTool[]
    call(name: string, rawArgs: string): Promise<string>  // never throws
    close(): Promise<void>
  }
  export async function openBatmatchTools(opts?: { dbFile?: string; rankingDir?: string; maxResultChars?: number }): Promise<ToolBridge>
  ```
- `tools` maps each MCP `listTools()` entry to
  `{ type: 'function', function: { name, description, parameters: inputSchema } }`.
- `call` parses `rawArgs` as JSON (`''` → `{}`) and runs `client.callTool`.
  It returns the first text block, cut to `maxResultChars` with a trailing
  `…[truncated]`. An MCP error or a bad call returns `Error: <message>`.

- [ ] **Step 1: Write the failing tests.** Use the ranking fixture from
  `__tests__/line-webhook.test.ts` (write `players/ranking-bat.json` to a tmp dir
  and pass `rankingDir`). The tmp `dbFile` doesn't exist.
  - `lists the five BatMatch tools`: sorted names equal
    `['describe_schema','find_player','get_ranking','live_schedule','query']`,
    and each has `parameters.type === 'object'`.
  - `get_ranking returns the board`:
    `call('get_ranking', '{"category":"BS U15","provider":"bat"}')` contains
    `Fixture Player`.
  - `truncates long results`: with `maxResultChars: 50` the result is at most
    `50 + '…[truncated]'.length` characters and ends with `…[truncated]`.
  - `bad arguments return an error result`: `call('get_ranking', '{not json')`
    and `call('nope', '{}')` both resolve to strings starting with `Error:`.
- [ ] **Step 2: Run them.** `npx jest __tests__/line-mcp-tools.test.ts` should FAIL
  because the module doesn't exist yet.
- [ ] **Step 3: Implement `openBatmatchTools`.** Build `createBatmatchDbServer`
  with `new MatchDbReader(dbFile ?? serverDbPath())`. Wire it with
  `InMemoryTransport.createLinkedPair()` and give each call a 10 s MCP timeout.
  `close()` closes the client and the server.
- [ ] **Step 4: Run the tests again.** Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(line): bridge BatMatch MCP tools to chat function tools`.

### Task 3: LLM config and the answer loop

**Files:**
- Modify: `package.json`, `package-lock.json` (`npm install openai@^7`)
- Create: `lib/line/llm.ts`, `lib/line/free-form.ts`
- Test: `__tests__/line-free-form.test.ts`

**Interfaces:**
- Consumes: `ToolBridge` (Task 2).
- Produces, in `lib/line/llm.ts`:
  ```ts
  export type LlmConfig = { baseURL: string; apiKey: string; model: string }
  export function readLlmConfig(env?: NodeJS.ProcessEnv): LlmConfig | null
  export type ChatCreate = (body: ChatCompletionCreateParamsNonStreaming, opts: { signal: AbortSignal }) => Promise<ChatCompletion>
  export function createChatCreate(cfg: LlmConfig): ChatCreate
  ```
  - `createChatCreate` uses `new OpenAI({ baseURL, apiKey, maxRetries: 0 })`
    with `defaultHeaders`
    `{ 'HTTP-Referer': 'https://batmatch.app', 'X-Title': 'BatMatch LINE' }`.
- Produces, in `lib/line/free-form.ts`:
  ```ts
  export const FALLBACK_TEXT: string            // exact text from Global Constraints
  export function buildSystemPrompt(now: Date): string
  export type FreeFormResult = { text: string; outcome: 'answered' | 'fallback' | 'timeout';
    rounds: number; tools: string[]; promptTokens: number; completionTokens: number }
  export async function answerFreeForm(question: string, deps: {
    create: ChatCreate; model: string; tools: Pick<ToolBridge, 'tools' | 'call'>
    now?: Date; timeoutMs?: number; maxRounds?: number }): Promise<FreeFormResult>   // never throws
  ```
- **Loop.**
  1. Start with `[system, user]` messages and call `create` with `tools`,
     `tool_choice: 'auto'`, `max_tokens: 800`, and one shared
     `AbortSignal.timeout(timeoutMs)`.
  2. If the reply has `tool_calls`, append the assistant message and one `tool`
     message per call (the result of `tools.call`), then repeat.
  3. Stop at the first reply without tool calls, or after `maxRounds`
     completions (→ `fallback`).
  4. The final text is trimmed and cut to 1,800 characters. Append
     `\nhttps://batmatch.app` unless the text already contains `batmatch.app`.
- **System prompt** (from the spec):
  - BatMatch is an unofficial mirror of BAT/BWF data.
  - Answer in the question's language, plain text (no Markdown), short.
  - Use tools for every fact. Say when the data has no answer, and never guess
    numbers.
  - Call `describe_schema` before writing SQL, and prefer the `player_matches`
    view.
  - Today is `YYYY-MM-DD` (Asia/Bangkok).

- [ ] **Step 1: Write the failing tests.** Use a fake `create`, scripted by a
  queue of completions, and fake tools.
  - `readLlmConfig needs key and model`: `{}` → `null`; key without model →
    `null`; key + model → `baseURL` is `https://openrouter.ai/api/v1`; an
    explicit `LLM_BASE_URL` is kept.
  - `direct answer`: one completion with content `"Warin won 12"` → `outcome`
    `answered`, `rounds` 1, text ends with `https://batmatch.app`.
  - `one tool round`: the first completion calls `find_player` with
    `{"name":"วริณ"}`, the second answers. `tools.call` receives
    `('find_player','{"name":"วริณ"}')`; the second request's messages include a
    `tool` message with the fake result and matching `tool_call_id`;
    `tools` is `['find_player']`.
  - `tool error is passed back to the model`: the fake `call` returns
    `'Error: boom'`; the next request contains it and the loop goes on to answer.
  - `stops after max rounds`: every completion calls a tool, `maxRounds: 3` →
    `create` called 3 times, outcome `fallback`, text `FALLBACK_TEXT`.
  - `timeout falls back`: `create` waits for its signal to abort, with
    `timeoutMs: 20` → outcome `timeout`, text `FALLBACK_TEXT`.
  - `model error falls back`: `create` rejects → outcome `fallback`.
  - `empty model answer falls back`: content `'   '` → text `FALLBACK_TEXT`.
  - `long answers are cut`: content of 5,000 characters → `text.length` ≤ 1,800
    plus the link line.
  - `token usage is summed`: two completions with `usage` → totals added up.
  - `system prompt carries the date`:
    `buildSystemPrompt(new Date('2026-12-10T20:00:00Z'))` contains `2026-12-11`
    (Bangkok) and `unofficial`.
- [ ] **Step 2: Run them.** `npx jest __tests__/line-free-form.test.ts` should FAIL
  because the modules don't exist yet.
- [ ] **Step 3: Install the package.** `npm install openai@^7`, then implement
  `lib/line/llm.ts` and `lib/line/free-form.ts`.
- [ ] **Step 4: Run the tests again.** Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(line): answer free-form questions with an OpenRouter tool loop`.

### Task 4: Webhook routing, background work and the loading indicator

**Files:**
- Modify: `app/api/line/webhook/route.ts`
- Test: `__tests__/line-webhook.test.ts` (add cases; mock `@/lib/line/llm` and `@/lib/line/mcp-tools`)

**Interfaces:**
- Consumes: `readLlmConfig`, `createChatCreate` (Task 3), `answerFreeForm`
  (Task 3), `openBatmatchTools` (Task 2).
- Produces: `export function __settleLineWorkForTesting(): Promise<void>`, which
  resolves when all background free-form work started by this module has
  settled.

**Behaviour**, per allowed event in the existing loop:
1. Match `RANK_COMMAND` first. A match runs the fixed path, unchanged.
2. Otherwise match `FREE_FORM = /^!bat[ \t]+(\S[\s\S]*)$/i` on the trimmed
   text. It must have a non-empty question, be in `dm` mode, and
   `readLlmConfig()` must not be null. Then `claimEvent`, and stop there if the
   claim fails.
3. A question over 500 characters gets a short reply:
   `Please keep questions under 500 characters.`
4. With `MAX_IN_FLIGHT` already running in this worker, reply
   `BatMatch is busy, try again in a minute.`
5. Otherwise:
   1. Fire `POST https://api.line.me/v2/bot/chat/loading/start` with
      `{ chatId: userId, loadingSeconds: 60 }`. Errors are ignored.
   2. Start the background job and add it to the pending set.
   3. Go on to the next event.
6. The background job:
   1. `openBatmatchTools()`
   2. `answerFreeForm()`
   3. `replyToLine()`
   4. Write the log line, then `close()` the bridge.
   5. Catch everything, so nothing is left as an unhandled rejection.
7. The response is still `200` and returns without waiting for background jobs.

- [ ] **Step 1: Write the failing tests.** Use DM env:
  `LINE_PILOT_MODE=dm`, `LINE_ALLOWED_USER_ID=userId`, `LLM_API_KEY=k`,
  `LLM_MODEL=m`. Use a DM event helper. `answerFreeForm` is mocked to return a
  fixed result; await `__settleLineWorkForTesting()` before asserting replies.
  - `free-form DM question is answered in the background`:
    `!bat วริณ ปีนี้ชนะกี่ครั้ง` → status 200. Before settle, the reply API
    hasn't been called. The loading API was called with `chatId: userId`. After
    settle, one reply carries the mocked text. `answerFreeForm` received
    `วริณ ปีนี้ชนะกี่ครั้ง`.
  - `fixed command never reaches the LLM`: `!bat ranking BS U17` → ranking
    reply and `answerFreeForm` not called.
  - `malformed command goes to the LLM`: `!bat ranking XYZ` →
    `answerFreeForm` called with `ranking XYZ`.
  - `bare !bat is ignored`: `!bat` and `!bat   ` → no reply and no LLM call.
  - `plain text is ignored`: `hello` → no reply and no LLM call.
  - `free-form off without key`: `LLM_API_KEY` deleted → no reply and no LLM
    call.
  - `group mode never reaches the LLM`: group env + group event
    `!bat who are you` → no LLM call.
  - `other DM user is ignored`: a different `U…` id → no LLM call.
  - `long question gets the length reply`: 501 characters after `!bat ` → reply
    text `Please keep questions under 500 characters.` and no LLM call.
  - `third concurrent question gets busy reply`: `answerFreeForm` mocked to wait
    on a manual promise; three events → the third gets the busy reply. Release
    the promise, settle, and expect 3 replies in total.
  - `redelivered event is answered once`: the same `webhookEventId` sent twice →
    one LLM call.
  - `slow answer whose reply is rejected does not throw`: the reply `fetch`
    returns 400 → settle resolves and `console.warn` is called with
    `'[line-webhook] LINE reply rejected', 400`.
  - `logs metadata only`: `console.info` was called once with
    `'[line-freeform]'`, and the logged JSON doesn't contain the question text.
- [ ] **Step 2: Run them.** `npx jest __tests__/line-webhook.test.ts` should show
  the new cases FAILING and the existing ones passing.
- [ ] **Step 3: Implement the routing and background work in `route.ts`.**
  Keep the existing checks and their order. Keep the route thin: the logic lives
  in `lib/line/*`.
- [ ] **Step 4: Run the tests again.** `npx jest __tests__/line-webhook.test.ts`
  should PASS, all old and new cases.
- [ ] **Step 5: Commit.** Message: `feat(line): route free-form DM questions to the LLM in the background`.

### Task 5: Docs, env example and the full check

**Files:**
- Modify: `.env.example`, `docs/line-webhook.md`, `docs/line-bot-handoff.md`

- [ ] **Step 1: Update `.env.example`.** Under the LINE block, add `LLM_BASE_URL=`
  (comment: default OpenRouter), `LLM_API_KEY=` and `LLM_MODEL=` (comment: a
  tool-calling model id; empty key or model = free-form off).
- [ ] **Step 2: Add a "Free-form questions" section to `docs/line-webhook.md`.**
  It should cover:
  - The trigger and that it works in DM only.
  - The env vars.
  - The limits.
  - That only metadata is logged.
  - How to turn it off: unset `LLM_API_KEY` and run `pm2 reload`.
  - The OpenRouter account setting that excludes providers which train on
    prompts.
- [ ] **Step 3: Update `docs/line-bot-handoff.md`.**
  - What's live: ranking for any BAT category (PR #19), and free-form once
    deployed.
  - Mark the open question as answered (DM only for now).
- [ ] **Step 4: Run the full check.**
  - `npx jest --ci` → all suites pass, exit 0.
  - `npm run lint` → no new errors.
  - `npm run build` → completes.
- [ ] **Step 5: Commit.** Message: `docs(line): document free-form questions and LLM settings`.

### Task 6: Ship (needs Ed's approval)

- [ ] **Step 1: Open the PR.** Push the branch and open a PR. Ed approves the merge.
- [ ] **Step 2: Deploy.** Run the DEPLOY.md one-liner; `npm install` picks up `openai`.
- [ ] **Step 3: Ed adds the settings.** He puts `LLM_API_KEY` and `LLM_MODEL` into
  `/root/app/.env.production` himself, then runs `pm2 reload bat-bracket`.
- [ ] **Step 4: Ed tests in the DM chat.**
  - `!bat วริณ ปีนี้ชนะกี่ครั้ง`: typing dots, then an answer.
  - `!bat ranking BS U17`: unchanged.
  - `hello`: silent.
  - Check the `[line-freeform]` lines in `pm2 logs bat-bracket` for model, tools
    and duration.
- [ ] **Step 5: Prove the SQL tool works inside the Next build.** Task 1's unit
  test can't do this. Ask a question that needs SQL, e.g.
  `!bat how many matches are in the database?`. The log line should show
  `"tools"` containing `"query"` and `"outcome":"answered"`. If it shows a
  query-runner error instead, Task 1's fallback path is wrong for the deployed
  layout.
