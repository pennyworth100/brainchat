import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CursorStore } from "../src/cursor-store.js";
import { pollRoomOnce } from "../src/monitor.js";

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
