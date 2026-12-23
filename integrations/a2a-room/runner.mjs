import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {RoomA2AAdapter} from './adapter.mjs';
import {parseDimleTarget} from '../../plugins/openclaw-dimle/src/client.js';
import {CursorStore} from '../../plugins/openclaw-dimle/src/cursor-store.js';
import {DeliveryStore} from '../../plugins/openclaw-dimle/src/delivery-store.js';
import {runDimleMonitor} from '../../plugins/openclaw-dimle/src/monitor.js';

// Keep opaque IDs byte-exact; the server paginates with PostgreSQL COLLATE "C".
const ROOM_ID = /^[A-Za-z0-9_-]{4,64}$/;
const MAX_ROOMS = 1000; // The monitor's bounded discovery batch limit.
const STAGING_EXCLUSIONS = ['storm935', 'spoon651'];

function exclusions(value = []) {
  if (!Array.isArray(value) || value.some(room => typeof room !== 'string')) {
    throw new Error('excludeRooms must be an array of room IDs');
  }
  return new Set(value.map(parseDimleTarget));
}

export function validateRunnerConfig(config) {
  if (!config || typeof config !== 'object') throw new Error('Subscription config required');
  if (!path.isAbsolute(config.stateDir || '')) throw new Error('Absolute persistent stateDir required');
  if (typeof config.subscriptionId !== 'string' || !/^[a-z0-9_-]{1,64}$/.test(config.subscriptionId)) {
    throw new Error('Invalid subscription ID');
  }
  if (config.discovery !== undefined && config.discovery !== 'global') throw new Error('Unsupported discovery mode');
  const global = config.discovery === 'global';
  if (global && config.legacyApi === true) throw new Error('Global discovery forbids legacyApi');
  const excludeRooms = exclusions(config.excludeRooms);
  const staging = config.subscriptionId === 'elon-staging-river372' ||
    /(?:^|[.-])staging(?:[.-]|$)/i.test(new URL(config.baseUrl).hostname);
  if (global && staging && STAGING_EXCLUSIONS.some(room => !excludeRooms.has(room))) {
    throw new Error('Staging global discovery requires excludeRooms: storm935, spoon651');
  }
  if (!global && typeof config.roomId !== 'string') throw new Error('Single-room subscription requires roomId');
  return {global, excludeRooms, roomId: global ? undefined : parseDimleTarget(config.roomId)};
}

// No cursor access, adapter creation or room history reads until ALL pages have
// succeeded and been validated. Every round starts at the beginning: rooms can
// be inserted lexicographically behind a previous round's final page cursor.
export async function discoverSubscriptionRooms({client, subscriptionId, excludeRooms = [], signal}) {
  const excluded = exclusions(excludeRooms);
  const rooms = [];
  let after = '';
  for (;;) {
    signal?.throwIfAborted();
    const page = await client.getSubscriptionRooms(subscriptionId, {after, limit:100});
    signal?.throwIfAborted();
    if (!page || !Array.isArray(page.rooms) || page.rooms.length > 100 ||
        !(page.nextCursor === null || (typeof page.nextCursor === 'string' && ROOM_ID.test(page.nextCursor)))) {
      throw new Error('Invalid discovered room page');
    }
    let previous = after;
    for (const room of page.rooms) {
      if (!room || typeof room.roomId !== 'string' || !ROOM_ID.test(room.roomId) ||
          !Number.isSafeInteger(room.initialCursor) || room.initialCursor < 0 || room.roomId <= previous) {
        throw new Error('Invalid or unordered discovered room entry');
      }
      previous = room.roomId;
      rooms.push({roomId:room.roomId, initialCursor:room.initialCursor});
      if (rooms.length > MAX_ROOMS) throw new Error('Discovered room batch exceeds 1000 rooms');
    }
    if (page.nextCursor === null) break;
    if (!page.rooms.length || page.nextCursor !== previous || page.nextCursor <= after) {
      throw new Error('Invalid discovery pagination cursor');
    }
    after = page.nextCursor;
  }
  // Validate excluded entries too; exclusions cannot hide a malformed response.
  return rooms.filter(room => !excluded.has(room.roomId));
}

async function waitForRetry(ms, signal) {
  try { await delay(ms, undefined, {signal}); }
  catch (error) { if (!signal.aborted) throw error; }
}

export function createSubscriptionRunner({config, client, transport}) {
  const {global, excludeRooms, roomId} = validateRunnerConfig(config);
  const cursorStore = new CursorStore(path.join(config.stateDir, 'cursors.json'));
  const deliveryStore = new DeliveryStore(path.join(config.stateDir, 'replies'));
  const adapters = new Map();
  let allowedRooms = new Set(global || excludeRooms.has(roomId) ? [] : [roomId]);
  let activated = false;
  let running = false;

  async function getRooms(signal) {
    const rooms = await discoverSubscriptionRooms({client, subscriptionId:config.subscriptionId,
      excludeRooms:[...excludeRooms], signal});
    allowedRooms = new Set(rooms.map(room => room.roomId));
    return rooms;
  }

  async function dispatch(event) {
    if (!allowedRooms.has(event.roomId) || excludeRooms.has(event.roomId)) {
      throw new Error('Room is outside the subscription scope');
    }
    let adapter = adapters.get(event.roomId);
    if (!adapter) {
      const roomId = event.roomId;
      adapter = new RoomA2AAdapter({roomId, subscriptionId:config.subscriptionId, transport,
        // Message IDs are globally unique in Dimle. Keep existing task/delivery
        // identities and paths intact, including retained river372 tasks.
        stateDir:path.join(config.stateDir, 'tasks'),
        getContext:() => client.getMessages(roomId, 0),
        sendReply:(id, text) => deliveryStore.send(id, text,
          () => client.sendMessage({roomId, text, clientMessageId:id}))});
      adapters.set(roomId, adapter);
    }
    return adapter.dispatch(event);
  }

  async function run({signal, log, onPoll, onPollPending, onPollError, onActivationError} = {}) {
    if (!signal) throw new Error('Runner requires an abort signal');
    if (running) throw new Error('Subscription runner is already running');
    running = true;
    try {
      let failures = 0;
      // Activation is server-idempotent. Retry a lost response with the SAME
      // subscription ID; neither retries nor created:false reset local state.
      while (global && !activated && !signal.aborted) {
        try {
          const result = await client.activateSubscription(config.subscriptionId);
          if (!result || typeof result.created !== 'boolean') throw new Error('Invalid subscription activation response');
          activated = true;
        } catch (error) {
          onActivationError?.(error);
          log?.warn?.('Subscription activation unavailable; retrying without resetting state');
          failures += 1;
          await waitForRetry(Math.min(30_000, Math.max(500, config.pollMs || 2000) * 2 ** Math.min(failures - 1, 5)), signal);
        }
      }
      if (signal.aborted) return;
      await runDimleMonitor({rooms:global ? [] : [...allowedRooms],
        ...(global ? {getRooms:() => getRooms(signal)} : {}),
        ownUsername:config.username, ownAliases:config.ownAliases || [],
        mentionPattern:config.mentionPattern || '\\bAlfred(?:zie)?\\b',
        legacyApi:config.legacyApi === true, pollMs:config.pollMs || 2000,
        client, cursorStore, signal, dispatch, log, onPoll, onPollPending, onPollError});
    } finally { running = false; }
  }
  return {run, dispatch, cursorStore, deliveryStore};
}
