import {DeliveryPendingError} from './delivery-pending.js';
import {contextMessage} from './message-context.js';
const DEFAULT_POLL_MS = 1000;

function wait(ms, signal) {
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); signal?.removeEventListener("abort",done); resolve(); };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
    if (signal?.aborted) done();
  });
}

export function messageText(event) {
  if (typeof event.message === "string" && event.message) return event.message;
  if (event.type === "file") return `[file: ${event.name || "attachment"}]`;
  if (event.type === "image") return "[image]";
  return `[${event.type || "event"}]`;
}

export async function pollRoomOnce({ roomId, ownUsername, ownAliases = [], mentionPattern, legacyApi = false, client, cursorStore, dispatch, signal }) {
  const savedCursor = await cursorStore.get(roomId);
  const events = (await client.getMessages(roomId, savedCursor ?? 0))
    .filter((event) => Number.isSafeInteger(event.id))
    .sort((left, right) => left.id - right.id);

  // A late fetch must not initialize durable state after the receiver stops.
  if (signal?.aborted) return { bootstrapped: false, processed: 0, cursor: savedCursor };

  if (savedCursor === null) {
    const highWatermark = events.at(-1)?.id ?? 0;
    await cursorStore.set(roomId, highWatermark);
    return { bootstrapped: true, processed: 0, cursor: highWatermark };
  }

  if (legacyApi && savedCursor > 0 && events.length && !events.some(e=>e.id===savedCursor) && events.at(-1).id>savedCursor) {
    throw new Error('History gap: saved cursor is outside the server history window; reconciliation required');
  }
  let cursor = savedCursor;
  let processed = 0;
  for (const event of events) {
    // Finish and persist an in-flight dispatch, but leave the next event for restart.
    if (signal?.aborted) break;
    if (event.id <= cursor) continue;
    const self = [ownUsername,...ownAliases].some(n=>n.toLocaleLowerCase()===String(event.username).toLocaleLowerCase());
    const text=messageText(event);
    const addressed = !mentionPattern || new RegExp(mentionPattern,'iu').test(text);
    if (!self && addressed && !text.trimStart().startsWith('/')) {
      await dispatch({ ...event, roomId, message: text,
        recentContext: events.filter(e=>e.id<event.id).slice(-20).map(contextMessage) });
      processed += 1;
    }
    cursor = event.id;
    await cursorStore.set(roomId, cursor);
  }
  return { bootstrapped: false, processed, cursor };
}

export async function runDimleMonitor(options) {
  const { signal, log } = options;
  const pollMs = Math.max(500, options.pollMs || DEFAULT_POLL_MS);
  let consecutiveFailures = 0;
  const pendingRooms = new Set();
  while (!signal.aborted) {
    const failures = [];
    let rooms = options.rooms;
    if (options.getRooms) {
      try {
        // The provider owns authenticated discovery and the durable activation
        // boundary. Never infer a new room's baseline from its first fetch.
        const discovered = await options.getRooms();
        if (signal.aborted) break;
        if (!Array.isArray(discovered) || discovered.length > 1000) {
          throw new Error('Invalid discovered room batch');
        }
        const seen = new Set();
        for (const room of discovered) {
          if (!room || typeof room.roomId !== 'string' ||
              !/^[A-Za-z0-9_-]{4,64}$/.test(room.roomId) ||
              !Number.isSafeInteger(room.initialCursor) || room.initialCursor < 0 ||
              seen.has(room.roomId)) throw new Error('Invalid discovered room entry');
          seen.add(room.roomId);
        }
        // Validate the entire bounded batch before touching persistent state.
        for (const room of discovered) {
          if (signal.aborted) break;
          if (await options.cursorStore.get(room.roomId) === null) {
            await options.cursorStore.set(room.roomId, room.initialCursor);
          }
        }
        rooms = discovered.map(room => room.roomId);
      } catch (error) {
        // A failed discovery is not an empty scope or permission to reset state.
        options.onPollError?.(error);
        log?.warn?.('Dimle room discovery failed; retrying without resetting cursors');
        consecutiveFailures += 1;
        await wait(Math.min(30_000, pollMs * 2 ** Math.min(consecutiveFailures, 5)), signal);
        continue;
      }
    }
    for (const roomId of rooms) {
      if (signal.aborted) break;
      try {
        const result = await pollRoomOnce({ ...options, roomId });
        pendingRooms.delete(roomId);
        options.onPoll?.(roomId, result);
      } catch (error) {
        if (error instanceof DeliveryPendingError) {
          if (!pendingRooms.has(roomId)) log?.info?.(`Dimle delivery pending in room ${roomId}; polling retained task`);
          pendingRooms.add(roomId);
          options.onPollPending?.(roomId);
        } else {
          pendingRooms.delete(roomId);
          failures.push({ roomId, error });
        }
      }
    }
    // Report after the round so another room's success cannot hide a failure.
    for (const { roomId, error } of failures) {
      options.onPollError?.(error);
      log?.warn?.(`Dimle receive failed in room ${roomId}; retrying (${error instanceof Error ? error.message : String(error)})`);
    }
    consecutiveFailures = failures.length ? consecutiveFailures + 1 : 0;
    await wait(failures.length
      ? Math.min(30_000, pollMs * 2 ** Math.min(consecutiveFailures, 5))
      : pollMs, signal);
  }
}
