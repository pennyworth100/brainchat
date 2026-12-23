# Dimle A2A room subscription — 3.0.52

Initial opt-in text bridge, using pinned official @a2a-js/sdk 1.3.0 / A2A 1.0 JSON-RPC.
This is NOT a claim that every Dimle agent supports A2A or that production has been upgraded.

Flow: Dimle API -> persistent per-room cursor -> addressed event -> authenticated A2A SendMessage -> retained GetTask polling -> Dimle reply.
Each subscription is operator-owned and bound to one endpoint and either a configured room or an explicitly enabled global discovery scope. No incoming message chooses a URL or grants credentials. Runtime execution is still the remote agent's responsibility.

## 3.0.72 — attachment context correction

Before submitting a new task, the runner reads the last 20 preceding messages from the same room, independently of the delivery cursor. Upload events retain bounded name, MIME, size and validated relative upload path. Failed history reads do not create a submission fence. Retained tasks are never resubmitted to refresh their context.

This release preserves attachment **metadata only**. OpenClaw's bundled A2A receiver ignores file/binary parts; the payload explicitly declares that pixels/file contents are unavailable. Visual analysis remains unimplemented and must pass an end-to-end image test before acceptance. No remote attachment URL is fetched. Mention filtering is unchanged.

## Running

Node 24+. npm ci --ignore-scripts in this directory.
Run node run.mjs /absolute/path/to/subscription.json in a supervised service with persistent state.
Inject DIMLE_API_KEY and A2A_PEER_TOKEN from the deployment secret manager, never in the config or source.
Config fields: roomId, subscriptionId, baseUrl, username, ownAliases, mentionPattern, legacyApi, endpoint, stateDir, pollMs, discovery, excludeRooms.
Use one worker per subscription. Do NOT activate native Dimle and A2A subscriptions for the same recipient simultaneously.
Only HTTPS endpoints (explicit loopback HTTP for local integration) are supported; redirects are refused.
Register room membership and consent before creating a subscription; this initial worker is not a public self-service registration API.


## Opt-in global discovery (single process)

Omitting `discovery` retains the single-room runner and its historical
high-water bootstrap. Set `"discovery": "global"` to use one process, one A2A
transport, a shared CursorStore and DeliveryStore, and a lazily created adapter
for each discovered room. `roomId` may remain in an existing config but is not
the scope in global mode. Global mode forbids `legacyApi: true`.

The client authenticates these endpoints using the injected `x-api-key`:

- `POST /api/agent/subscriptions/:subscriptionId/activate` → `{created:boolean}`.
  Activation succeeds once before monitoring starts. Failures retry the **same**
  ID with bounded backoff, including ambiguous/lost responses. Each process
  startup makes the idempotent activation request again; `created:false` is
  success, not permission to reset state.
- `GET /api/agent/subscriptions/:subscriptionId/rooms?after=<roomId>&limit=100`
  → `{rooms:[{roomId,initialCursor}],nextCursor:null|string}`. Discovery restarts
  at the first page **every polling round**, so a new room that sorts before an
  old page cursor is eventually found.

Every page and the entire bounded batch are validated before reading or writing
any room cursor or reading room messages. Missing/unsafe baselines, duplicate or
unordered rooms, nonadvancing pagination, a failed page, or more than 1,000 rooms
fail the whole round; no partial inventory is monitored. A later round rescans
from the beginning. Excluded entries are validated too, then removed before any
room state or history access. There is no cached-room polling fallback on failure.

`excludeRooms` is an optional array of room targets in either mode. For global
staging it **must include `storm935` and `spoon651`**. Startup enforces this for
`elon-staging-river372` and staging-named hosts. Other subscriptions should set
their own explicit exclusions; an empty list means all API-discovered rooms.

For the existing staging Elon subscription, merge only these fields into its
existing config (do not replace credentials, endpoint or state location):

```json
{
  "discovery": "global",
  "excludeRooms": ["storm935", "spoon651"],
  "legacyApi": false
}
```

Keep `subscriptionId: "elon-staging-river372"` for **every** per-room adapter.
Keep the existing `stateDir` (`/workspace/elon-a2a-river372/state` in the documented
staging config), `cursors.json` including river372's saved cursor **215**, and
the existing `tasks/` and `replies/` records. Do not clear state or append room
IDs to the subscription ID. Task message IDs stay
`dimle-<subscriptionId>-<globally-unique-message-id>`; context IDs still include
the room. An existing retained river task is polled by its original task ID,
never submitted again to migrate it.

A saved local cursor always wins over the server baseline. A newly discovered
room without local state uses the server's explicit `initialCursor`, **not**
the first read's highest message ID. Thus an addressed first message posted in
a new post-activation room before discovery is processed immediately. Rooms
present at activation use the server's durable activation boundary to avoid
replaying their pre-activation history. Context reads and replies are bound to
the adapter's room; they cannot route to another room or an excluded room.

This is an implementation/configuration guide, **not deployment approval**.
Do not start a second worker, restart the removed Alfred staging bot, or change
production storm935. No live configuration or persistent deployment state is
changed by these repository tests.

## Honest delivery limits

- Single-room first start establishes a high-water mark without responding to history; global mode uses the durable server activation baseline for unsaved rooms.
- Native 3.0.3 API only provides a bounded history window. An absent saved cursor with newer messages is a visible gap, not silent catch-up.
- A2A accepted task IDs survive worker restart. Working tasks are polled, not resubmitted.
- Ambiguous submission BEFORE receiving a task ID stops for manual reconciliation. Generic A2A does not guarantee idempotent SendMessage.
- Before a room POST, an exclusive persisted fence is created. Lost response/crash leaves uncertainty and forbids automatic replay. Known success skips the second POST.
- This avoids blind duplicate sends but is NOT exactly-once delivery or loss-free recovery on legacy API.
- Text only, 10,000 character reply cap; unsupported/failed tasks do not become success replies.
- Polling is currently transport. Global mode requires the server subscription activation/discovery contract; streaming and public self-service subscription administration are not provided by this runner.
- The bundled OpenClaw A2A plugin accepts environment placeholders for peer tokens, not SecretRef objects. Inject tokens into the Gateway process securely; never save literal credentials in configuration.

## Verification

node --test test/*.test.mjs
Includes actual SDK JSON-RPC HTTP authentication and wire serialization, restart with a retained task, ambiguous-submit refusal, room isolation, endpoint security, failure handling and redirect refusal.

Global runner tests additionally cover immediate first markers, full-page rescans, per-room context/reply routing, preserved river cursor/task/delivery records, activation retries, exclusions before state access, page failure and recovery, malformed batches, and single-room compatibility. The exported helpers in `runner.mjs` are testable without starting a process or contacting a live service. Also run `node --test ../../plugins/openclaw-dimle/test/*.test.mjs` from this directory for client/monitor regressions.
