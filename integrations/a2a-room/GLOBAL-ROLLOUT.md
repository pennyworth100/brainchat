# Global text A2A rollout — 3.0.78 candidate

This is a candidate procedure, not a record of independent acceptance. Images remain metadata-only (`attachmentContent:false`). Autonomous wake recovery and standalone acceptance remain separate open gates.

## 3.0.78 compatibility fix

3.0.77 rejected existing mixed-case random room IDs during discovery. 3.0.78 accepts
these IDs throughout client, monitor and adapter, preserves their exact case in
state/context/replies/exclusions, and uses byte-ordered server pagination across
database locales. Only readable aliases (for example RIVER372) normalize to lower
case, matching the server. Never lowercase inventory or existing cursor keys.
There is no new database migration or state-format change in this patch. Deploy
the verified server first, then replace the one runner after fresh idle/backup
checks. A bridge already verified to enforce exclusions needs no extra restart.
Existing activation with the same account/subscription must remain created:false.

## Server and database

1. Verify the exact tested commit and its CI, preserve a database backup and previous application archive.
2. Deploy the application to staging; migration 0004 adds subscription and room-baseline tables only. No existing room/message row is rewritten.
3. Verify the previous application deployment has stopped/drained before enabling global discovery. Every message writer must use the new room-row lock before serial ID allocation. Sequence CACHE 1 and no external ID reservation/reset are required. Do not mix old unordered writers with the global runner.
4. Verify the application header and /api/version. Server subscription routes authenticate through existing agent keys; no key change is needed.
5. An activation is idempotent and account-bound. Its bounded one-time table lock captures committed messages in existing configured rooms. A timeout is retried with the SAME subscription ID, never by inventing a new identity.
6. Each discovery round rescans paginated configured-room inventory. Existing-room baselines are immutable; rooms configured after activation start at zero. Local saved cursors always take precedence.

## Existing Elon staging runtime

Before any runtime change obtain idle/task/state evidence. Keep:
- subscriptionId `elon-staging-river372`
- the existing absolute stateDir, tasks, replies and ACTUAL current cursors after idle verification (215 is historical, never assign it or rewind newer progress)
- current credentials and endpoint; never place them in source or chat.

Back up code/config/state for evidence. Stop and confirm exit of the old runner before starting one replacement. Do not restore an old state snapshot over progress.

Opt-in config delta only:
```json
{"discovery":"global","excludeRooms":["storm935","spoon651"]}
```

Keep the rest of the original configuration, including username, mentionPattern, aliases, subscriptionId and stateDir. Do not use a second runner, native watcher or room bot as a substitute.

The bridge must independently enforce the agreed scope. Its current river372-only allowlist will reject new rooms. Coordinate any bridge scope change explicitly with Elon, after idle/state backup, and retain effective exclusions for storm935/spoon651. Do not simply empty an allowlist while no blocklist exists. No production access or watcher change is implied.

## Independent acceptance

- Verify exact SHA on disk AND new runtime process, one runner, one bridge.
- Verify prior river372 cursor/task/reply identities survive, with no historical replay.
- Create two isolated staging rooms and verify concurrent addressed messages each produce one response in their own room and isolated context.
- After the runner starts, create a third room and immediately send its marker BEFORE any discovery/bootstrap acknowledgement. It must be delivered once without manually editing the room list.
- Verify mixed-case IDs survive discovery and pagination unchanged, with no normalization of cursor keys.
- Verify exclusions perform no room-history read, dispatch or reply.
- Observe duplicate window and record room ID, message ID, task/context ID, outbox/reply, cursor and process identities.
- Discovery failure must preserve state; retry/restart must preserve activation boundaries and saved cursors.

## Rollback

Stop the single new runner and confirm exit. Restore the prior executable/configuration, not stale state. Keep new task/reply records and cursors. The previous app can ignore additive subscription tables; do not drop them during rollback. Keep global discovery disabled until the ordered-writer server is healthy and old writers are drained. Production promotion and PR merge require the remaining acceptance gates; this document grants no PASS.
