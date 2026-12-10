# LINE bot conversation memory: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A free-form `!bat` question in Ed's DM sees the last 3 answered
exchanges from the past 10 minutes, so follow-ups work.

**Architecture:**
- A small file store, `lib/line/memory.ts`, keeps one JSON file per chat under
  `<data dir>/line-memory/`, named by a hash of the user ID. Both PM2 processes
  share it.
- `answerFreeForm` takes the earlier turns as `history`.
- The webhook's background job reads memory before answering and saves the new
  turn after a successful answer.

**Tech Stack:** Node `fs`/`crypto`, Jest, the existing `lib/line/*` modules.

**Spec:** `docs/superpowers/specs/2026-12-10-line-bot-conversation-memory-design.md`

## Global Constraints

- `MEMORY_TURNS = 3`, `MEMORY_TTL_MS = 10 * 60_000`,
  `MEMORY_TEXT_MAX_CHARS = 1_800`.
- File path: `path.join(path.dirname(matchDbPath()), 'line-memory', sha256hex(userId) + '.json')`.
  The raw user ID never appears in a file name or in file contents.
- File shape: `{ "turns": [{ "q": string, "a": string, "at": number }] }`, newest last.
- Memory failures never throw out of the memory module and never stop an answer.
- Only `outcome === 'answered'` turns are saved. Fixed commands and group mode
  never read or write memory.
- No question or reply text in logs. The log line gains `"memory": <turns used>`.

## Review Focus

1. Two questions handled at once by the two PM2 processes, both saving → the
   file must stay valid JSON (atomic rename). One turn may be lost, which is
   acceptable. Task 1 test: `concurrent saves leave a valid file`.
2. A clock jump or a future `at` → an entry with `at > now` is treated as
   expired, not kept forever. Task 1 test: `future timestamps are dropped`.
3. The memory folder doesn't exist yet on first use → it is created. Task 1 test:
   `creates the folder on first save`.
4. A follow-up after a fallback → the fallback isn't remembered, and earlier
   good turns are still used. Task 3 test: `a fallback is not saved`.
5. The stored answer already ends with the BatMatch link → it is stored as sent.
   Replaying it as an assistant turn is fine, so there's no special handling and
   no test.

---

### Task 1: Memory store

**Files:**
- Create: `lib/line/memory.ts`
- Test: `__tests__/line-memory.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type MemoryTurn = { q: string; a: string; at: number }
  export const MEMORY_TURNS = 3
  export const MEMORY_TTL_MS = 600_000
  export function memoryDir(): string                       // path.join(path.dirname(matchDbPath()), 'line-memory')
  export function readMemory(userId: string, opts?: { dir?: string; now?: number }): MemoryTurn[]   // never throws
  export function saveTurn(userId: string, q: string, a: string, opts?: { dir?: string; now?: number }): void  // never throws
  ```
- `saveTurn`:
  1. Read the current turns (expired ones dropped) and append
     `{ q, a, at: now }`, each text cut to 1,800 characters.
  2. Keep the last 3.
  3. Write `<file>.<pid>.<random>.tmp`, then `rename` it over the file.
  4. Delete every `*.json` in the folder whose mtime is older than 10 minutes
     (other chats' files).

- [ ] **Step 1: Write the failing tests.** Each test uses its own temp `dir`.
  - `empty when nothing saved`: `readMemory('U1', { dir })` → `[]`.
  - `saves and reads back a turn`: `saveTurn('U1','q1','a1',{dir,now:1000})`,
    then `readMemory('U1',{dir,now:2000})` → `[{q:'q1',a:'a1',at:1000}]`.
  - `keeps only the last three`: 4 saves → reads `q2,q3,q4`.
  - `drops turns older than ten minutes`: saved at `now=0`, read at
    `now=600_001` → `[]`. Read at `600_000` → 1 turn.
  - `future timestamps are dropped`: write a file by hand with `at: now + 60_000`
    → `readMemory` returns `[]`.
  - `cuts long text`: a 5,000-character answer is stored as 1,800 characters.
  - `chats are separate`: a save for `U1` doesn't show up for `U2`.
  - `file name and contents never hold the user ID`: after
    `saveTurn('Uabc123', …)`, no file name in `dir` and no file contents contain
    `Uabc123`.
  - `corrupt file reads as empty and is replaced on save`: write `{not json` to
    the user's path → `readMemory` gives `[]`; `saveTurn` then gives 1 turn.
  - `creates the folder on first save`: `dir` = a non-existent subfolder →
    `saveTurn` succeeds.
  - `prunes other stale chats on save`: create `old.json`, set its mtime
    11 minutes ago with `fs.utimesSync`, then save for `U1` → `old.json` is gone
    and the `U1` file remains.
  - `concurrent saves leave a valid file`: run 20 `saveTurn` calls for `U1` in a
    `Promise.all` of microtasks → `JSON.parse` of the file succeeds, and there
    are ≤ 3 turns.
  - `memoryDir follows BATMATCH_DB`: with `BATMATCH_DB=/x/y/batmatch.db` →
    `/x/y/line-memory`.
- [ ] **Step 2: Run them.** `npx jest __tests__/line-memory.test.ts` should FAIL:
  the module doesn't exist yet.
- [ ] **Step 3: Implement `lib/line/memory.ts`.** Use `createHash('sha256')`
  from `node:crypto`. Validate the parsed file with a zod schema, treating a
  mismatch as empty. Wrap every fs call so nothing throws out of the module.
- [ ] **Step 4: Run the tests again.** Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(line): add short conversation memory store`.

### Task 2: History in the answer loop

**Files:**
- Modify: `lib/line/free-form.ts`
- Test: `__tests__/line-free-form.test.ts`

**Interfaces:**
- Consumes: `MemoryTurn` (Task 1).
- Produces: `answerFreeForm(question, deps)`, where `deps` gains
  `history?: MemoryTurn[]`. The order of messages sent is
  `[system, …history.flatMap(t => [{role:'user',content:t.q},{role:'assistant',content:t.a}]), {role:'user',content:question}]`.

- [ ] **Step 1: Write the failing tests.**
  - `history goes between the system prompt and the question`: with
    `history: [{q:'Ren vs 2012?',a:'79 played',at:0}]`, the first request's
    messages have roles `['system','user','assistant','user']`. The contents of
    entries 1–3 are `'Ren vs 2012?'`, `'79 played'` and the question.
  - `no history keeps the old shape`: roles are `['system','user']`.
- [ ] **Step 2: Run them.** `npx jest __tests__/line-free-form.test.ts` should
  FAIL on the first test.
- [ ] **Step 3: Implement.** Add the `history` option and build the messages
  as above.
- [ ] **Step 4: Run the tests again.** Expected: PASS, all cases.
- [ ] **Step 5: Commit.** Message: `feat(line): pass earlier turns to the model`.

### Task 3: Webhook wiring, docs and full check

**Files:**
- Modify: `app/api/line/webhook/route.ts`, `docs/line-webhook.md`
- Test: `__tests__/line-webhook.test.ts`. Use the real memory store. The test
  env already sets `BATMATCH_DB` to a temp dir, so memory lands in
  `<tmp>/line-memory`. Clear that folder in `beforeEach`.

**Interfaces:**
- Consumes: `readMemory`, `saveTurn` (Task 1) and `answerFreeForm`'s `history`
  (Task 2).
- **Behaviour** in `answerInBackground(token, replyToken, question, cfg, userId)`:
  1. `history = readMemory(userId)`.
  2. Pass `history` to `answerFreeForm`.
  3. If the outcome is `answered`, call `saveTurn(userId, question, result.text)`.
  4. The log gains `memory: history.length`.
  5. The call site passes `user as string`.

- [ ] **Step 1: Write the failing tests.** `answerFreeForm` stays mocked as now.
  - `follow-up sees the earlier exchange`:
    1. Send `!bat first`, with the mock returning text `A1`, then settle.
    2. Send `!bat second`, then settle.
    3. The second call's `deps.history` equals
       `[expect.objectContaining({ q: 'first', a: 'A1' })]`.
  - `a fallback is not saved`: the mock returns `outcome: 'fallback'` for
    `!bat x`; the next question's `history` is `[]`.
  - `memory count is logged without text`: after one answered question, the
    second log line has `memory: 1`, and no logged string contains `first` or
    `A1`.
  - `fixed commands do not touch memory`: after `!bat ranking BS U15`,
    `<tmp>/line-memory` doesn't exist or is empty.
- [ ] **Step 2: Run them.** `npx jest __tests__/line-webhook.test.ts` should
  show the new cases FAILING.
- [ ] **Step 3: Implement the wiring in `route.ts`.**
- [ ] **Step 4: Run the tests again.** `npx jest __tests__/line-webhook.test.ts`
  should PASS.
- [ ] **Step 5: Update the "Free-form questions" section of `docs/line-webhook.md`.**
  Add one bullet: memory keeps the last 3 answered exchanges for 10 minutes,
  under `.cache/line-memory/`, with file names hashed from the LINE user ID.
  Deleting that folder clears it.
- [ ] **Step 6: Run the full check.**
  - `npx tsc --noEmit -p .` → no output.
  - `npx jest --ci` → exit 0.
  - `npm run build` → exit 0.
- [ ] **Step 7: Commit.** Message: `feat(line): remember the last three exchanges in DMs`.

### Task 4: Ship (needs Ed's approval)

- [ ] **Step 1: Merge and deploy.** Merge into main, push, and deploy with the
  DEPLOY.md one-liner.
- [ ] **Step 2: Ed tests in LINE.** He asks the Ren question, then
  `!bat และสถิติแข่งกับคู่แข่งที่อายุเท่ากันหรืออ่อนกว่าล่ะ` ("and the record
  against opponents the same age or younger?"). The second answer should be
  about Ren, and its log line should show `"memory":1`.
