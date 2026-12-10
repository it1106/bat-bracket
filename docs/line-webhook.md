# BatMatch LINE pilot

This route replies to `!bat ranking BS U15` in one approved LINE group. It returns up to five entries from the BAT board, the published date, and the BatMatch link. It calls the existing `get_ranking` MCP tool in-process against the local ranking cache; it does not publish an MCP endpoint or use an AI model. It makes no player-detail or SQL requests.

## Deployment checklist

1. Deploy this change using the BatMatch deployment process. Set `LINE_CHANNEL_SECRET` and `LINE_CHANNEL_ACCESS_TOKEN` in the production app's secret environment and reload the app. Never commit or send them in chat. `.cache/players/ranking-bat.json` must be readable under the app's working directory (or under `players/` next to `BATMATCH_DB`, if overridden).
2. In LINE Developers Console, open the BatMatch Messaging API channel. Set the webhook URL to `https://batmatch.app/api/line/webhook`, select **Verify**, and enable **Use webhook**. The request is `POST`; a browser `GET` isn't a verification test. Keep platform webhook redelivery off for the pilot. Enable **Allow bot to join group chats**, and disable built-in replies if they should not respond independently.
3. To find the test group's ID, leave `LINE_ALLOWED_GROUP_ID` unset, set `LINE_LOG_GROUP_JOIN=1`, and reload. Invite the Official Account into the test group. Look for `[line-webhook] joined group` in the app logs. This temporary mode records the ID from the signed join event only, not member IDs or messages, and sends no replies. If the bot is already in the group, remove and re-invite it to obtain a fresh join event.
4. Set `LINE_ALLOWED_GROUP_ID` to that ID, remove `LINE_LOG_GROUP_JOIN`, and reload. Tell group members the bot receives group events but ignores and does not log conversation. Send `!bat ranking BS U15`; compare against the BAT leaderboard and check the published date. Send ordinary text and an unsupported command: neither should get a reply. Check LINE console delivery and app logs; HTTP 200 acknowledges receipt, not reply delivery.

The handler rejects unsigned requests and bounds request size. Verify that the hosting ingress enforces a request-body read deadline before making the route reachable. Deduplication is per worker and temporary; it is not a durable shared retry queue. The bot uses only LINE reply tokens, not push messages. Stop the pilot by turning off **Use webhook** or removing `LINE_ALLOWED_GROUP_ID` and reloading (leave join logging off).

Official references: [LINE webhook setup](https://developers.line.biz/en/docs/messaging-api/building-bot/#setting-webhook-url), [group settings](https://developers.line.biz/en/docs/messaging-api/group-chats/), [signature verification](https://developers.line.biz/en/docs/messaging-api/verify-webhook-signature/).
