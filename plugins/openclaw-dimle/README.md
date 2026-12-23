# Dimle native OpenClaw channel — 3.0.52

Opt-in room listener; current installation target is storm935 only.
Supports current OpenClaw group ingress and explicit legacy Dimle 3.0.3 API compatibility.

## Configuration
Install with the supported OpenClaw plugin manager.
Configure channels.dimle with enabled, HTTPS baseUrl, apiKey SecretRef, username, ownAliases, rooms, agentId, absolute stateDir, pollMs, mentionPattern, legacyApi.
Non-secret example: username Alfred, ownAliases ["Alfred (AI)"], rooms ["storm935"], agentId dimle, pollMs 2000, legacyApi true.
Use a dedicated restricted agent with no shell, file, config or admin tools. Never route room text to the operator main session.
Legacy room names are display names, NOT verified human/operator identities.
secret-contract-api.js publishes apiKey targets for SecretRef resolution; never write plaintext keys to config.

## Delivery and access
- Separate group session: agent:<agentId>:dimle:group:<room>.
- Outbound room allowlist; commands disabled, no room-granted tools.
- Own aliases ignored; only addressed messages invoke inference.
- Context: preceding 20 fetched events, 2000 chars each, quoted room data.
- Host bot-pair guard limits repeated agent-to-agent turns.
- Initial start saves current high-water mark without replay.
- Cursor advances only after dispatch returns. Receive/dispatch failures retry.
- Replies use exclusive persisted send fences. Confirmed sends do not repeat. Ambiguous POST/crash requires reconciliation; no blind resend.
- legacyApi uses username in POST and bounded history. Missing saved cursor with newer messages is a gap error, NOT loss-free recovery.
- Without legacyApi, use server-owned identity and clientMessageId on Dimle >=3.0.5.
- Group context, SDK import, secret-target exports and unit regressions are verified separately from live delivery.

Polling-based. A2A lives in ../../integrations/a2a-room; never run both recipients for the same identity/room simultaneously.
Connected status means successful polling, not merely a started process.
stateDir holds private cursor/reply records and must survive restarts.
Legacy safety prioritizes avoiding duplicate sends over blindly retrying uncertain operations.
npm test runs local regressions. Application code and production deployment are unchanged.

## Process-crash coverage (3.0.66)
`test/process-restart.test.mjs` kills a child with SIGKILL after a durable
synthetic effect but before cursor advancement, then starts two fresh processes.
With a `sent` reply fence, replay with the same delivery ID and text reuses the
stored result and advances the cursor without repeating the effect. With a
`sending` fence, replay fails closed for manual reconciliation and leaves the
cursor unchanged. This checks the production CursorStore/DeliveryStore locally,
not HTTP delivery, SDK inference, power-loss durability, or live exactly-once
execution. Inference may run again; changed reply text also requires reconciliation.

The 3.0.67 regression retries changed reply text in two fresh processes for each
fence state. Both attempts must fail closed with byte-identical fence and cursor
files and no additional synthetic effect. Subsequent original-text retries still
follow the `sent`/`sending` behavior above; no automatic reconciliation is implied.

The 3.0.68 regression runs the production monitor in two fresh processes after
an uncertain-send SIGKILL. The blocked room is polled first; a second room with
the same event ID still advances and sends once, while the first room's fence
and cursor remain unchanged. This is local room-state isolation, not live
access-control or multi-agent acceptance.
