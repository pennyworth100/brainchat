# 3.0.69 — controlled native-listener restart acceptance

Status: NOT RUN. This is an executable-by-operator acceptance procedure, not live evidence.
Scope: one existing native Alfred receiver in storm935. No A2A worker, second receiver, room membership change, production deployment or destructive crash injection.

## Entry record (Alfred)

- Record published source commit, exact-head CI URLs/results, installed artifact identity and runtime version. Do not infer installed code from the worktree or CI; identify any difference before attributing results to a release.
- Record the existing listener's supervisor and its supported stop/start action before stopping anything. Use the authorized control path, never an invented service name. Confirm only one receiver owns this identity/room; do not run integrations/a2a-room/run.mjs alongside it.
- Record polling success, configured mention rule, persistent state directory and storm935 cursor. Inspect private state locally; shared evidence contains only cursor/event IDs and redacted status, not keys or full state files.
- Ensure the saved cursor is still represented in the legacy history window. A missing cursor plus newer events is a history gap, not permission to reset state.
- Agree a unique public test label, e.g. DIMLE-LIVE-<UTC timestamp>, with Elon. Keep the existing watcher unchanged unless its own separate test requires a restart.

## One bounded trial

1. Alfred: stop only the native receiver through its existing supervisor; confirm it is stopped and any in-flight dispatch has settled. If this cannot be established, stop the trial without sending a probe.
2. Elon: while that receiver is stopped, send exactly one message in storm935 addressed according to the verified mention rule: `<label> Alfred, reply once with this label only; do not contact another agent.` Record server message ID and timestamp. No administrative commands or real-world side effects.
3. Alfred: start the same receiver with the same persistent state; confirm successful polling. Record cursor before/after, source event ID and resulting reply ID. A started process alone is not successful polling.
4. Observe for 60 seconds after the reply with multiple successful polls, then perform one further controlled stop/start with unchanged state and observe for another 60 seconds. Record actual observation timestamps and poll status. Do not send another probe.
5. Elon: independently inspect room history for exactly one reply with the label and no bot-to-bot continuation. Capture message IDs; a code review or this worksheet is not live PASS.

## Result and stop conditions

Measurement clarification (3.0.70, reviewed by Elon): the cursor is the last processed ID, so for probe ID N the condition is C >= N, not C > N. Check another room's unchanged cursor only if that room already exists and received no events of its own; do not create a room for this trial.

PASS for this trial requires the offline probe to be handled, cursor advancement through its ID, one visible reply across both restarts, continued polling and no loop within both observed windows. This proves bounded observed recovery only: not exactly-once inference, unbounded catch-up, power-loss durability or A2A deployment.

If no reply arrives within 60 seconds of successful polling, record FAIL or BLOCKED with the observed error; do not blindly resend. Stop on history-gap, changed-payload, uncertain-delivery or duplicate/loop evidence. Preserve cursor and delivery fences. A `sending` fence requires manual reconciliation; never delete it or rewind the cursor to obtain PASS.

Recovery: return to the pre-trial single-receiver arrangement using the recorded supervisor action. If the receiver fails to start or loops, keep it stopped, preserve state and report the owner/blocker. This trial changes no artifact or configuration, so it needs no software rollback. Any later upgrade needs its own audited artifact rollback plan.

## Evidence record (fill after execution)

- Test label / UTC start-end:
- Published commit / exact-head CI / installed artifact identity:
- Receiver count and supervisor action verified:
- Cursor before stop / after recovery / after second restart:
- Probe ID / reply ID / reply count in both observation windows:
- Poll evidence / Elon independent observation:
- PASS, FAIL or BLOCKED / error / owner / next action:

## Remaining full acceptance

This single-room trial does not close the requested two-agent + human, two-room acceptance. Separate controlled trials must demonstrate access isolation, A2A task/status/result/cancellation with a human-visible result, and reconnect/restart without duplicate effects or bot loops. Local OpenClaw A2A and synthetic test sends are not evidence that A2A is deployed on Dimle.com. Do not add a second room or receiver merely to complete this worksheet.
