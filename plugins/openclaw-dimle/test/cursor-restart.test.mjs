import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CursorStore } from "../src/cursor-store.js";
import { pollRoomOnce, runDimleMonitor } from "../src/monitor.js";

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "dimle-cursor-restart-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return path.join(directory, "state", "cursors.json");
}

test("durable cursor catches up once after store recreation and preserves other room cursors", async (t) => {
  const file = await fixture(t);
  const before = new CursorStore(file);
  await before.set("storm935", 10);
  await before.set("fixture-room-b", 70);
  const dispatched = [];
  const options = {
    roomId: "storm935", ownUsername: "Alfred", legacyApi: true,
    client: { getMessages: async (room, cursor) => {
      assert.equal(room, "storm935");
      assert.ok([10, 12].includes(cursor));
      return [
        { id: 12, username: "Max", message: "catch-up" },
        { id: 10, username: "Max", message: "already committed" },
        { id: 11, username: "Alfred", message: "self" },
        { id: 12, username: "Max", message: "catch-up" },
      ];
    } },
    dispatch: async (event) => dispatched.push(event.id),
  };
  const first = await pollRoomOnce({ ...options, cursorStore: new CursorStore(file) });
  assert.deepEqual(first, { bootstrapped: false, processed: 1, cursor: 12 });
  const second = await pollRoomOnce({ ...options, cursorStore: new CursorStore(file) });
  assert.deepEqual(second, { bootstrapped: false, processed: 0, cursor: 12 });
  assert.deepEqual(dispatched, [12]);
  const restored = new CursorStore(file);
  assert.equal(await restored.get("storm935"), 12);
  assert.equal(await restored.get("fixture-room-b"), 70);
});

test("failed dispatch leaves a durable cursor that retries after store recreation", async (t) => {
  const file = await fixture(t);
  await new CursorStore(file).set("storm935", 20);
  const options = {
    roomId: "storm935", ownUsername: "Alfred", legacyApi: true,
    client: { getMessages: async () => [
      { id: 20, username: "Max", message: "committed" },
      { id: 21, username: "Max", message: "pending" },
    ] },
  };
  await assert.rejects(pollRoomOnce({
    ...options, cursorStore: new CursorStore(file),
    dispatch: async () => { throw new Error("fixture offline"); },
  }), /fixture offline/);
  assert.equal(await new CursorStore(file).get("storm935"), 20);
  const delivered = [];
  const result = await pollRoomOnce({
    ...options, cursorStore: new CursorStore(file),
    dispatch: async (event) => delivered.push(event.id),
  });
  assert.deepEqual(delivered, [21]);
  assert.equal(result.processed, 1);
  assert.equal(await new CursorStore(file).get("storm935"), 21);
});

test("history gap remains blocked across store recreations without changing durable state", async (t) => {
  const file = await fixture(t);
  const initial = new CursorStore(file);
  await initial.set("storm935", 30);
  await initial.set("fixture-room-b", 70);
  const saved = await fs.readFile(file, "utf8");
  let dispatches = 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    await assert.rejects(pollRoomOnce({
      roomId: "storm935", ownUsername: "Alfred", legacyApi: true,
      cursorStore: new CursorStore(file),
      client: { getMessages: async (room, cursor) => {
        assert.equal(room, "storm935");
        assert.equal(cursor, 30);
        return [{ id: 500, username: "Max", message: "outside retained window" }];
      } },
      dispatch: async () => { dispatches++; },
    }), /History gap/);
    assert.equal(await fs.readFile(file, "utf8"), saved);
    const restored = new CursorStore(file);
    assert.equal(await restored.get("storm935"), 30);
    assert.equal(await restored.get("fixture-room-b"), 70);
  }
  assert.equal(dispatches, 0);
});

test("invalid persisted cursors stop polling without fetching or overwriting state", async (t) => {
  const file = await fixture(t);
  await fs.mkdir(path.dirname(file), { recursive: true });
  for (const raw of ['null', '[]', '42', '"cursor"', '{"storm935":-1}', '{"storm935":"30"}', '{"storm935":1.5}', '{"storm935":9007199254740992}', '{"storm935":30,"fixture-room-b":null}']) {
    await fs.writeFile(file, raw);
    const store = new CursorStore(file);
    let fetches = 0;
    let dispatches = 0;
    for (let attempt = 0; attempt < 2; attempt++) {
      await assert.rejects(pollRoomOnce({
        roomId: "storm935", ownUsername: "Alfred", cursorStore: store,
        client: { getMessages: async () => { fetches++; return []; } },
        dispatch: async () => { dispatches++; },
      }), /Invalid Dimle cursor state/);
    }
    await assert.rejects(store.set("storm935", 100), /Invalid Dimle cursor state/);
    assert.equal(fetches, 0);
    assert.equal(dispatches, 0);
    assert.equal(await fs.readFile(file, "utf8"), raw);
  }
});

test("concurrent room cursor writes survive store recreation", async (t) => {
  const file = await fixture(t);
  const store = new CursorStore(file);
  await store.set("storm935", 10);
  await store.set("fixture-room-b", 70);
  await Promise.all([
    store.set("storm935", 11),
    store.set("fixture-room-b", 71),
    store.set("storm935", 12),
  ]);
  const restored = new CursorStore(file);
  for (const [room, value] of [["storm935", 12], ["fixture-room-b", 71]]) {
    assert.equal(await store.get(room), value);
    assert.equal(await restored.get(room), value);
  }
});

test("failed cursor write preserves state and permits a later write", async (t) => {
  const file = await fixture(t);
  const store = new CursorStore(file);
  await store.set("storm935", 10);
  const saved = await fs.readFile(file, "utf8");
  const temporary = `${file}.${process.pid}.tmp`;
  await fs.mkdir(temporary);
  await assert.rejects(store.set("storm935", 11), { code: "EISDIR" });
  assert.equal(await store.get("storm935"), 10);
  assert.equal(await fs.readFile(file, "utf8"), saved);
  await fs.rmdir(temporary);
  await store.set("fixture-room-b", 71);
  const restored = new CursorStore(file);
  assert.equal(await restored.get("storm935"), 10);
  assert.equal(await restored.get("fixture-room-b"), 71);
});

test("equal message IDs in two rooms remain independent across store recreation", async (t) => {
  const file = await fixture(t);
  const rooms = ["fixture-room-a", "fixture-room-b"];
  const store = new CursorStore(file);
  for (const room of rooms) await store.set(room, 10);
  const delivered = [];
  const poll = (roomId, cursorStore) => pollRoomOnce({
    roomId, cursorStore, ownUsername: "Alfred", legacyApi: true,
    client: { getMessages: async (room, cursor) => {
      assert.equal(room, roomId);
      assert.ok([10, 11].includes(cursor));
      return [
        { id: 10, username: "Max", message: "committed" },
        { id: 11, username: "Max", message: `pending in ${room}` },
        { id: 11, username: "Max", message: `pending in ${room}` },
      ];
    } },
    dispatch: async (event) => delivered.push([event.roomId, event.id, event.message]),
  });
  assert.deepEqual(await poll(rooms[0], store), { bootstrapped: false, processed: 1, cursor: 11 });
  assert.equal(await new CursorStore(file).get(rooms[1]), 10);
  assert.deepEqual(await poll(rooms[1], store), { bootstrapped: false, processed: 1, cursor: 11 });
  const restored = new CursorStore(file);
  for (const room of rooms) {
    assert.equal(await restored.get(room), 11);
    assert.deepEqual(await poll(room, restored), { bootstrapped: false, processed: 0, cursor: 11 });
  }
  assert.deepEqual(delivered, rooms.map(room => [room, 11, `pending in ${room}`]));
});

test("filtered bot traffic stays committed when addressed dispatch fails across restart", async (t) => {
  const file = await fixture(t);
  await new CursorStore(file).set("fixture-room-a", 10);
  const events = [
    { id: 10, username: "Max", message: "committed" },
    { id: 11, username: "aLfReD", message: "Alfred self" },
    { id: 12, username: "ALFRED (AI)", message: "Alfred alias" },
    { id: 13, username: "Max", message: "ordinary context" },
    { id: 14, username: "Max", message: "  /Alfred command" },
    { id: 15, username: "Max", message: "Alfredzie, retry this" },
  ];
  const fetchedCursors = [];
  const options = {
    roomId: "fixture-room-a", ownUsername: "Alfred", ownAliases: ["Alfred (AI)"],
    mentionPattern: "\\bAlfred(?:zie)?\\b", legacyApi: true,
    client: { getMessages: async (_, cursor) => {
      fetchedCursors.push(cursor);
      return events;
    } },
  };
  const attempts = [];
  await assert.rejects(pollRoomOnce({
    ...options, cursorStore: new CursorStore(file),
    dispatch: async event => { attempts.push(event.id); throw new Error("fixture unavailable"); },
  }), /fixture unavailable/);
  assert.deepEqual(attempts, [15]);
  assert.equal(await new CursorStore(file).get("fixture-room-a"), 14);
  const delivered = [];
  const dispatch = async event => delivered.push(event.id);
  assert.deepEqual(await pollRoomOnce({ ...options, cursorStore: new CursorStore(file), dispatch }),
    { bootstrapped: false, processed: 1, cursor: 15 });
  assert.deepEqual(await pollRoomOnce({ ...options, cursorStore: new CursorStore(file), dispatch }),
    { bootstrapped: false, processed: 0, cursor: 15 });
  assert.deepEqual(delivered, [15]);
  assert.deepEqual(fetchedCursors, [10, 14, 15]);
  assert.equal(await new CursorStore(file).get("fixture-room-a"), 15);
});

test("denied first room does not starve the next room or lose durable cursors", async (t) => {
  const file = await fixture(t);
  const rooms = ["fixture-room-denied", "fixture-room-allowed"];
  const store = new CursorStore(file);
  for (const room of rooms) await store.set(room, 10);
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), 1500);
  t.after(() => { clearTimeout(deadline); controller.abort(); });
  const denied = Object.assign(new Error("fixture forbidden"), { status: 403 });
  const errors = [];
  const statusEvents = [];
  const delivered = [];
  const fetched = [];
  let accessRestored = false;
  const options = {
    ownUsername: "Alfred", cursorStore: store,
    client: { getMessages: async (room, cursor) => {
      fetched.push([room, cursor]);
      if (room === rooms[0] && !accessRestored) throw denied;
      return [{ id: 11, username: "Max", message: "pending" }];
    } },
    dispatch: async event => delivered.push([event.roomId, event.id]),
  };
  await runDimleMonitor({
    ...options, rooms, signal: controller.signal, pollMs: 500,
    onPollError: error => { errors.push(error); statusEvents.push("error"); },
    onPoll: room => { statusEvents.push(room); if (room === rooms[1]) controller.abort(); },
  });
  assert.deepEqual(errors, [denied]);
  assert.deepEqual(statusEvents, [rooms[1], "error"]);
  assert.deepEqual(fetched, rooms.map(room => [room, 10]));
  assert.deepEqual(delivered, [[rooms[1], 11]]);
  const restored = new CursorStore(file);
  assert.equal(await restored.get(rooms[0]), 10);
  assert.equal(await restored.get(rooms[1]), 11);
  accessRestored = true;
  for (const roomId of rooms) {
    await pollRoomOnce({ ...options, roomId, cursorStore: restored });
  }
  assert.deepEqual(delivered, [[rooms[1], 11], [rooms[0], 11]]);
  for (const room of rooms) assert.equal(await new CursorStore(file).get(room), 11);
});

test("failed dispatch in first room preserves partial progress while next room completes", async (t) => {
  const file = await fixture(t);
  const rooms = ["fixture-room-retry", "fixture-room-healthy"];
  const store = new CursorStore(file);
  for (const room of rooms) await store.set(room, 10);
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), 1500);
  t.after(() => { clearTimeout(deadline); controller.abort(); });
  const failure = new Error("fixture dispatch unavailable");
  const delivered = [];
  const attempts = [];
  const errors = [];
  let fail = true;
  const options = {
    ownUsername: "Alfred", cursorStore: store,
    client: { getMessages: async () => [
      { id: 11, username: "Max", message: "first" },
      { id: 12, username: "Max", message: "second" },
    ] },
    dispatch: async event => {
      const key = [event.roomId, event.id];
      attempts.push(key);
      if (fail && event.roomId === rooms[0] && event.id === 12) throw failure;
      delivered.push(key);
    },
  };
  await runDimleMonitor({
    ...options, rooms, signal: controller.signal, pollMs: 500,
    onPollError: error => errors.push(error),
    onPoll: room => { if (room === rooms[1]) controller.abort(); },
  });
  assert.deepEqual(errors, [failure]);
  assert.deepEqual(delivered, [[rooms[0], 11], [rooms[1], 11], [rooms[1], 12]]);
  const restored = new CursorStore(file);
  assert.equal(await restored.get(rooms[0]), 11);
  assert.equal(await restored.get(rooms[1]), 12);
  fail = false;
  for (const roomId of rooms) await pollRoomOnce({ ...options, roomId, cursorStore: restored });
  assert.deepEqual(delivered, [[rooms[0], 11], [rooms[1], 11], [rooms[1], 12], [rooms[0], 12]]);
  assert.deepEqual(attempts, [[rooms[0], 11], [rooms[0], 12], [rooms[1], 11], [rooms[1], 12], [rooms[0], 12]]);
  for (const roomId of rooms) {
    const result = await pollRoomOnce({ ...options, roomId, cursorStore: new CursorStore(file) });
    assert.equal(result.processed, 0);
    assert.equal(result.cursor, 12);
  }
  assert.equal(attempts.length, 5);
});

test("stop during dispatch commits only the in-flight event and leaves the rest for restart", async (t) => {
  const file = await fixture(t);
  const roomId = "fixture-room-stop";
  await new CursorStore(file).set(roomId, 10);
  const controller = new AbortController();
  const delivered = [];
  const options = {
    roomId, ownUsername: "Alfred",
    client: { getMessages: async () => [
      { id: 11, username: "Max", message: "in flight" },
      { id: 12, username: "Max", message: "pending until restart" },
    ] },
    dispatch: async event => {
      delivered.push(event.id);
      controller.abort();
    },
  };
  assert.deepEqual(await pollRoomOnce({
    ...options, cursorStore: new CursorStore(file), signal: controller.signal,
  }), { bootstrapped: false, processed: 1, cursor: 11 });
  assert.deepEqual(delivered, [11]);
  assert.equal(await new CursorStore(file).get(roomId), 11);
  const resumed = { ...options, cursorStore: new CursorStore(file),
    signal: new AbortController().signal, dispatch: async event => delivered.push(event.id) };
  assert.deepEqual(await pollRoomOnce(resumed), { bootstrapped: false, processed: 1, cursor: 12 });
  assert.deepEqual(await pollRoomOnce({ ...resumed, cursorStore: new CursorStore(file) }),
    { bootstrapped: false, processed: 0, cursor: 12 });
  assert.deepEqual(delivered, [11, 12]);
});

test("stop with failed in-flight dispatch leaves both events pending for restart", async (t) => {
  const file = await fixture(t);
  const roomId = "fixture-room-stop-failure";
  await new CursorStore(file).set(roomId, 10);
  const controller = new AbortController();
  const failure = new Error("fixture stopped dispatch failed");
  const attempts = [];
  const errors = [];
  const delivered = [];
  const options = {
    ownUsername: "Alfred",
    client: { getMessages: async () => [
      { id: 11, username: "Max", message: "in flight" },
      { id: 12, username: "Max", message: "already fetched, not acknowledged" },
    ] },
  };
  await runDimleMonitor({
    ...options, rooms: [roomId], cursorStore: new CursorStore(file),
    signal: controller.signal,
    dispatch: async event => {
      attempts.push(event.id);
      controller.abort();
      throw failure;
    },
    onPoll: () => assert.fail("failed dispatch must not report a successful poll"),
    onPollError: error => errors.push(error),
  });
  assert.deepEqual(attempts, [11]);
  assert.deepEqual(errors, [failure]);
  assert.equal(await new CursorStore(file).get(roomId), 10);
  const resumed = {
    ...options, roomId, signal: new AbortController().signal,
    dispatch: async event => delivered.push(event.id),
  };
  assert.deepEqual(await pollRoomOnce({ ...resumed, cursorStore: new CursorStore(file) }),
    { bootstrapped: false, processed: 2, cursor: 12 });
  assert.deepEqual(await pollRoomOnce({ ...resumed, cursorStore: new CursorStore(file) }),
    { bootstrapped: false, processed: 0, cursor: 12 });
  assert.deepEqual(delivered, [11, 12]);
  assert.equal(await new CursorStore(file).get(roomId), 12);
});

test("stop during history fetch leaves late events pending for restart", { timeout: 5000 }, async t => {
  const file = await fixture(t);
  const roomId = "fixture-room-late-fetch";
  await new CursorStore(file).set(roomId, 10);
  const saved = await fs.readFile(file, "utf8");
  const controller = new AbortController();
  const events = [
    { id: 10, username: "Max", message: "committed" },
    { id: 11, username: "Max", message: "late response" },
    { id: 12, username: "Max", message: "pending" },
  ];
  let fetched, release;
  const started = new Promise(resolve => { fetched = resolve; });
  const response = new Promise(resolve => { release = resolve; });
  const delivered = [];
  const options = {
    roomId, ownUsername: "Alfred", legacyApi: true,
    dispatch: async event => delivered.push(event.id),
  };
  const pending = pollRoomOnce({
    ...options, cursorStore: new CursorStore(file), signal: controller.signal,
    client: { getMessages: async (room, cursor) => {
      assert.equal(room, roomId);
      assert.equal(cursor, 10);
      fetched();
      return response;
    } },
  });
  await started;
  controller.abort();
  release(events);
  assert.deepEqual(await pending, { bootstrapped: false, processed: 0, cursor: 10 });
  assert.deepEqual(delivered, []);
  assert.equal(await fs.readFile(file, "utf8"), saved);
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.deepEqual(await pollRoomOnce({
      ...options, cursorStore: new CursorStore(file), signal: new AbortController().signal,
      client: { getMessages: async () => events },
    }), { bootstrapped: false, processed: attempt === 0 ? 2 : 0, cursor: 12 });
  }
  assert.deepEqual(delivered, [11, 12]);
  assert.equal(await new CursorStore(file).get(roomId), 12);
});

test("stop during initial history fetch does not bootstrap or modify another room", { timeout: 5000 }, async t => {
  const file = await fixture(t);
  const roomId = "fixture-room-first-fetch";
  await new CursorStore(file).set("fixture-room-existing", 70);
  const saved = await fs.readFile(file, "utf8");
  const controller = new AbortController();
  let fetched, release;
  const started = new Promise(resolve => { fetched = resolve; });
  const response = new Promise(resolve => { release = resolve; });
  const events = [{ id: 11, username: "Max", message: "initial history" }];
  const delivered = [];
  const options = {
    roomId, ownUsername: "Alfred",
    dispatch: async event => delivered.push(event.id),
  };
  const pending = pollRoomOnce({
    ...options, cursorStore: new CursorStore(file), signal: controller.signal,
    client: { getMessages: async (room, cursor) => {
      assert.equal(room, roomId);
      assert.equal(cursor, 0);
      fetched();
      return response;
    } },
  });
  await started;
  controller.abort();
  release(events);
  assert.deepEqual(await pending, { bootstrapped: false, processed: 0, cursor: null });
  assert.equal(await fs.readFile(file, "utf8"), saved);
  assert.equal(await new CursorStore(file).get(roomId), null);
  assert.deepEqual(delivered, []);
  // Restart retains the existing first-start policy: baseline history, not replay it.
  assert.deepEqual(await pollRoomOnce({
    ...options, cursorStore: new CursorStore(file),
    client: { getMessages: async () => events },
  }), { bootstrapped: true, processed: 0, cursor: 11 });
  const restored = new CursorStore(file);
  assert.equal(await restored.get(roomId), 11);
  assert.equal(await restored.get("fixture-room-existing"), 70);
  assert.deepEqual(delivered, []);
});
