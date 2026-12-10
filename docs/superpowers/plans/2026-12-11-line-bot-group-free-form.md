# LINE bot group free-form: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In a new `LINE_PILOT_MODE=both`, any member of the allowed group can
ask free-form `!bat` questions, and Ed's DM keeps working.

**Architecture:** All changes are in `app/api/line/webhook/route.ts`.
- The mode decides which sources are allowed.
- Free-form runs for DM sources (in `dm` or `both` mode) and for the allowed
  group (in `both` mode only).
- `answerInBackground` takes a memory key, a chat kind and an optional quote
  token in place of the bare user ID.
- `memory.ts` is unchanged: it already hashes whatever key it's given.

**Tech Stack:** Next.js route, zod, Jest (`__tests__/line-webhook.test.ts` harness).

**Spec:** `docs/superpowers/specs/2026-12-11-line-bot-group-free-form-design.md`

## Global Constraints

- **Modes.**
  - `dm` and `group` behave exactly as today; an unset mode means `group`.
  - `both` = DM from `LINE_ALLOWED_USER_ID` plus group events from
    `LINE_ALLOWED_GROUP_ID`; each half is active only if its ID is set.
- **Free-form.** Allowed for DM sources in `dm` and `both`, and for the allowed
  group in `both` only. It still needs `readLlmConfig()`.
- **Limits.** `QUESTION_MAX_CHARS` 500, `MAX_IN_FLIGHT` 2 (shared), and the
  existing TOO_LONG and BUSY replies.
- **Memory key.**
  - DM: `userId`.
  - Group: `${groupId}:${userId}`.
  - A group message with no `userId` → `history = []` and nothing is saved.
- **Quoting.** Group free-form replies include `quoteToken` when the event has
  `message.quoteToken`. DM replies never include it.
- **Loading indicator.** Only for DM.
- **Rankings.** In `both` mode, group ranking replies allow every category; the
  BS U15-only rule stays for `group` mode.
- **Join log.** A `join` event from any group logs
  `console.info('[line-webhook] joined group', groupId)`. It never replies.
- **Free-form log.** The `[line-freeform]` line adds `chat: 'dm' | 'group'`. No
  user IDs, group IDs or text.

## Review Focus

1. **A group other than the allowed one sends `!bat question` in `both` mode** →
   no LLM call and no reply. Task 1 test: `both mode ignores other groups`.
2. **A DM from another user in `both` mode** → ignored. Task 1 test:
   `both mode ignores other DM users`.
3. **`group` mode with an LLM config** → free-form is still not answered.
   Task 1 test: `group mode never answers free-form`.
4. **`both` mode with only the user ID set** (no group) → DM works and group
   events are ignored. Task 1 test: `both mode with no group ID serves DM only`.
5. **Two members ask in the group** → each sees only their own memory. Task 1
   test: `group memory is per member`.

---

### Task 1: `both` mode with group free-form

**Files:**
- Modify: `app/api/line/webhook/route.ts`
- Test: `__tests__/line-webhook.test.ts`

**Interfaces:**
- `answerInBackground(token, replyToken, question, cfg, chat: { kind: 'dm' | 'group'; memoryKey?: string; quoteToken?: string })`
- `replyToLine(token, replyToken, text, quoteToken?: string)`: the message is
  `{ type: 'text', text, ...(quoteToken && { quoteToken }) }`.
- The `lineEvent` schema adds `message.quoteToken: z.string().max(256).optional()`.

- [ ] **Step 1: Write the failing tests.** Add a helper `gm(text, sender = userId)`
  for a group message event from `groupId` with `quoteToken: 'q-1'`, and
  `enableBoth()`, which sets `LINE_PILOT_MODE=both`, both IDs and the LLM env.
  - `both mode answers a group question with a quote`: `gm('!bat hi')`, then
    settle. `answerMock` is called once, and the reply body's
    `messages[0].quoteToken` is `'q-1'`. No call to the loading URL.
  - `both mode still answers DM`: `dm('!bat hi')` → answered, loading shown,
    and the reply has no `quoteToken`.
  - `both mode ignores other groups`: `gm` with another group ID → no
    `answerMock` call and no reply.
  - `both mode ignores other DM users`: a DM from another valid user ID → no
    call.
  - `group mode never answers free-form`: `LINE_PILOT_MODE=group` + LLM env +
    `gm('!bat hi')` → no `answerMock` call.
  - `both mode with no group ID serves DM only`: delete
    `LINE_ALLOWED_GROUP_ID`. DM is answered; `gm` is not.
  - `group memory is per member`:
    1. Member A asks with mock text `A1`, then settle.
    2. Member B asks, then settle.
    3. Member A asks again.
    4. Expected history: B's is `[]`; A's second has `q` = A's first question.
  - `group memory is separate from DM memory`: Ed asks in the DM, then asks in
    the group → the group call's `history` is `[]`.
  - `group message without userId gets no memory`: the source has no `userId`
    → answered, with `history` `[]`, and no memory file is written.
  - `log line says which chat`: the group question's log has `chat: 'group'`
    and contains neither `groupId` nor `userId`.
  - `both mode allows any ranking category in the group`:
    `gm('!bat ranking MS')` → a ranking reply is sent. (Use the existing
    ranking fixture pattern.)
- [ ] **Step 2: Run them.** `npx jest __tests__/line-webhook.test.ts` → the new
  cases FAIL.
- [ ] **Step 3: Implement the mode and source checks.** Then wire up free-form
  for both chats, the memory key, quoting, the log field and the rankings rule.
- [ ] **Step 4: Run them again.** `npx jest __tests__/line-webhook.test.ts` →
  all PASS, including every existing `dm` and `group` test, unchanged.
- [ ] **Step 5: Commit.** Message: `feat(line): answer free-form questions in the allowed group`.

### Task 2: Join log, docs, full check

**Files:**
- Modify: `app/api/line/webhook/route.ts`, `docs/line-webhook.md`, `.env.example`
- Test: `__tests__/line-webhook.test.ts`

- [ ] **Step 1: Write the failing tests.**
  - `a join event logs the group ID`: send `{ type: 'join', source: { type: 'group', groupId: 'C…' }, replyToken, webhookEventId }`
    in any mode → `console.info` is called with
    `('[line-webhook] joined group', groupId)`, and no reply is sent.
  - `a join outside a group logs nothing`.
- [ ] **Step 2: Run them.** They FAIL.
- [ ] **Step 3: Implement.** Handle the join before the allowed-source check.
- [ ] **Step 4: Run them again.** They PASS.
- [ ] **Step 5: Update the docs.**
  - `docs/line-webhook.md`: describe `both` mode, group free-form (any member,
    quoted replies, no typing indicator), the per-member memory key, and how to
    get the group ID from the join log.
  - `.env.example`: list `both` among the `LINE_PILOT_MODE` values, and note
    that `LINE_ALLOWED_GROUP_ID` comes from the join log.
- [ ] **Step 6: Run the full check.**
  - `npx tsc --noEmit -p .` → no output.
  - `npx jest --ci` → exit 0.
  - `npm run build` → exit 0.
- [ ] **Step 7: Commit.** Message: `feat(line): log the group ID on join; document both mode`.

### Task 3: Ship (needs Ed's approval)

- [ ] **Step 1: Merge and deploy.** Merge into main, push, and deploy with the
  DEPLOY.md one-liner.
- [ ] **Step 2: Get the group ID.** Ed adds the bot to the group, and the
  `joined group` log line gives the ID.
- [ ] **Step 3: Switch the server over.** Set `LINE_ALLOWED_GROUP_ID` and
  `LINE_PILOT_MODE=both` in `.env.production`, then run
  `pm2 reload bat-bracket --update-env`.
- [ ] **Step 4: Test in LINE.** A member asks `!bat …` in the group and gets a
  quoted answer. Ed's DM still works.
