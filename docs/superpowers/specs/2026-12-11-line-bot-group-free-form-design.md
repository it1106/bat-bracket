# LINE bot: free-form questions in the group — design

Status: approved by Ed, 2026-12-11. This extends
`2026-12-10-line-bot-free-form-openrouter-design.md` (free-form was DM-only)
and `2026-12-10-line-bot-conversation-memory-design.md`.

## Intent

Ed wants the group's members to ask `!bat <question>` the way he does in his
DM, while his DM keeps working.

## Decisions (Ed)

- Any member of the allowed group may ask. There is no per-person cap.
- Same limits as DM: 10 rounds, 45 s, 500-character questions.
- Memory is per member.

## Approaches

1. **New mode `LINE_PILOT_MODE=both` (chosen).** DM for the allowed user, plus
   the allowed group.
2. **Free-form in `group` mode only.** Rejected: it turns Ed's DM off.
3. **Any group.** Rejected: anyone who adds the bot could spend tokens.

## Design

- **Modes.**
  - `dm` and `group` behave as today.
  - An unset mode still means `group`.
  - `both` accepts:
    - DM events from `LINE_ALLOWED_USER_ID`;
    - group events from `LINE_ALLOWED_GROUP_ID`.
  - Each half works only if its ID is set.
- **Free-form.**
  - Allowed in a DM in `dm` and `both` modes.
  - Allowed in the allowed group only in `both` mode.
  - `group` mode keeps free-form off, as before.
  - Needs an LLM config, as before.
- **Limits.**
  - Unchanged, and the same for group and DM.
  - `MAX_IN_FLIGHT` 2 per worker, shared by DM and group, with the "busy"
    reply.
- **Memory key.**
  - DM: the user ID, as now, so existing memory keeps working.
  - Group: `<groupId>:<userId>`, so the same person's group and DM memories
    stay separate.
  - The key is hashed as now.
  - A group message with no `userId` is answered without memory.
- **Quoting.** Group replies carry the event's `quoteToken`, when present, so
  the answer quotes the question. DM replies are unchanged.
- **Typing indicator.** DM only; LINE doesn't support it in groups.
- **Rankings.** In `both` mode, the group gets every category. `group` mode
  keeps its BS U15-only rule. (Claude's call, offered to Ed.)
- **Setup.**
  - A `join` event logs `[line-webhook] joined group <groupId>`, so Ed can copy
    the ID into `LINE_ALLOWED_GROUP_ID`.
  - Nothing else is logged about groups.
- **Logging.** The `[line-freeform]` line gains `"chat":"dm"|"group"`. Still no
  question or reply text, and no user IDs.

## Anti-goals

- Answering in any group other than the allowed one.
- User IDs or question text in logs.
- A change to how `dm` or `group` mode behaves today.

## Left to the builder

- Function names and how the mode checks are factored.
- Tests use the existing webhook harness.
