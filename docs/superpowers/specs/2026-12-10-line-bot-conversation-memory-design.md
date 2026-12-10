# LINE bot: short conversation memory — design

Status: approved by Ed, 2026-12-10. This amends
`2026-12-10-line-bot-free-form-openrouter-design.md`, which had "no
conversation memory" as a non-goal.

## Intent

Ed asked the Ren question and then followed up with "and against opponents the
same age or younger?". The bot answered the first one correctly but asked "which
player?" for the follow-up, because each question stood alone. Ed wants
follow-ups to work within a short chat.

## Goals

- A free-form question sees the last 3 answered exchanges from the same chat,
  if they are less than 10 minutes old.
- Both PM2 processes see the same memory.

## Non-goals

- Memory for fixed commands or groups.
- Remembering tool results. A follow-up runs its own queries.
- Long-term history, and any command to clear memory.

## Anti-goals

- The LINE user ID is written to disk.
- Question or reply text in logs, or kept on disk past about 10 minutes.
- A memory read or write failure stopping an answer.

## Approaches

1. **A JSON file per chat under `.cache/line-memory/` (chosen).**
   - Both processes share it.
   - No new dependency.
   - A corrupt file loses one conversation, nothing else.
2. **A SQLite file.** More machinery than 3 short entries need.
3. **In-process memory.** Ruled out: PM2 runs 2 processes, and a follow-up
   handled by the other one would forget everything.

## Design

- **Store.**
  - Location: `<dir of matchDbPath()>/line-memory/<sha256(userId) hex>.json`.
  - Contents: `{ "turns": [{ "q": string, "a": string, "at": epoch ms }] }`.
  - Each `q` and `a` is cut to 1,800 characters.
  - At most 3 turns, newest last.
- **Read.**
  - Drop turns older than 10 minutes.
  - A missing, unreadable or invalid file means no memory, never an error.
- **Write.**
  - Only after an `answered` outcome: append the turn, keep the last 3, write
    it atomically (temp file, then rename).
  - Then delete files in the folder not modified for 10 minutes.
  - Failures are swallowed.
- **Use.** `answerFreeForm` takes `history`, the earlier turns. They go between
  the system prompt and the new question as user/assistant messages.
- **Wiring.** The webhook's background job:
  1. reads memory for the allowed DM user;
  2. answers;
  3. on success, writes the new turn.
- **Logging.** The `[line-freeform]` line adds `"memory": <number of turns used>`.
  Still no question or reply text.

## Left to the builder

- Module name and exact function signatures (suggested: `lib/line/memory.ts`).
- Tests with a temp directory and a controllable clock:
  - expiry
  - the 3-turn cap
  - hashing (no raw ID in the file name or contents)
  - a corrupt file
  - pruning
  - history reaching the model
  - the webhook passing and saving memory
