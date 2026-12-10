# BatMatch LINE pilot

The webhook accepts the single command `!bat ranking BS U15` and returns up to five published BAT rankings, the publication date, and a BatMatch link. The read-only `get_ranking` MCP tool runs in-process against the local ranking cache; there is no public MCP endpoint or AI model.

## First smoke test: Ed only

1. Do not deploy or expose the route until the normal review/deployment approvals are in place and the ingress owner has verified the effective body-size limit and body-read deadline for `POST /api/line/webhook`. Use the production app's secret environment for `LINE_CHANNEL_SECRET` and `LINE_CHANNEL_ACCESS_TOKEN`. The app needs read access to `.cache/players/ranking-bat.json` (or `players/ranking-bat.json` beside `BATMATCH_DB` when overridden).
2. If Ed has access to the BatMatch Messaging API channel, have **Ed himself** sign in to LINE Developers Console with the LINE account he will use to send the test DM. In that channel's **Basic settings**, use **Your user ID**. This field identifies the signed-in account; another admin's value is not Ed's. Use the ID for the BatMatch channel's provider: LINE user IDs are provider-scoped and can differ for the same person across providers. Do not use a LINE handle, display name, or an ID from an unrelated provider. If this method is unavailable, leave replies disabled until the channel owner can verify Ed's ID through a separately approved identity flow under the same provider. Never enroll the first sender or turn on webhook body logging to discover an ID.
3. Through the authorized operator, put that one ID directly into the server's protected environment as `LINE_ALLOWED_USER_ID` and set `LINE_PILOT_MODE=dm`. Keep `LINE_ALLOWED_GROUP_ID` unset for this smoke test. Do not copy raw IDs, reply tokens, credentials, or payloads into Git, tickets, logs, or chat. Reload via the normal deployment process. DM mode never replies in groups or rooms, even if a group ID is left configured; a missing or invalid user ID does not fall back to group mode.
4. After approval, the authorized LINE channel operator sets `https://batmatch.app/api/line/webhook`, selects **Verify**, and enables **Use webhook**. Leave platform redelivery and built-in auto-replies off. Verification is a signed `POST`, not a browser `GET`.
5. Ed sends `!bat ranking BS U15` in a 1:1 chat with the Official Account and checks the reply and publication date against the leaderboard. Ordinary text and unsupported commands should get no reply, and a consenting second account sending the command should get no reply. HTTP 200 only acknowledges the webhook; it does not prove delivery.

## Later: separately approved group test

A real group test is deferred until after the DM smoke test, not waived. Agree on one test group and notify participants before enabling group replies. The authorized operator must obtain the ID for that specific group through a controlled, signature-verified LINE join event without logging or retaining the payload (if this cannot be done safely, leave group replies disabled). The old `LINE_LOG_GROUP_JOIN` flag no longer logs group IDs. Set `LINE_PILOT_MODE=group` and `LINE_ALLOWED_GROUP_ID` to the approved group in the protected environment, remove `LINE_ALLOWED_USER_ID`, and reload. Verify the command and silence on ordinary text and unsupported commands in the real group before any group rollout.

## Stop the pilot

Turn off **Use webhook**, or set `LINE_PILOT_MODE=disabled`, clear both allowlists, and reload. Do not simply unset the mode if a group allowlist may still be configured: an unset mode retains the original group-only behavior. Unrecognized modes send no replies. The handler uses LINE reply tokens only; deduplication is temporary and per worker, not a durable retry queue.

Official references: [LINE user IDs](https://developers.line.biz/en/docs/messaging-api/getting-user-ids/), [webhook setup](https://developers.line.biz/en/docs/messaging-api/building-bot/#setting-webhook-url), [group settings](https://developers.line.biz/en/docs/messaging-api/group-chats/), [signature verification](https://developers.line.biz/en/docs/messaging-api/verify-webhook-signature/).
