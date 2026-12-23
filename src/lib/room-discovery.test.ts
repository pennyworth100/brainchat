import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import express from "express";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { createRoomDiscoveryRouter, type RoomPageReader } from "./room-discovery";

const principals = [{ accountId: "elon", username: "Elon", key: "synthetic-test-key" }];
async function fixture(t: TestContext, read: RoomPageReader, configured = true) {
  const app = express();
  app.use("/api/agent/rooms", createRoomDiscoveryRouter(configured ? principals : [], read));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/agent/rooms`;
}
const headers = { "x-api-key": "synthetic-test-key" };

test("room inventory rejects absent and incorrect credentials before reading", async t => {
  const url = await fixture(t, async () => { throw new Error("must not read"); });
  for (const h of [new Headers(), new Headers({ "x-api-key": "incorrect" })]) {
    assert.equal((await fetch(url, { headers: h })).status, 401);
  }
});
test("unconfigured inventory fails closed", async t => {
  const url = await fixture(t, async () => [], false);
  assert.equal((await fetch(url, { headers })).status, 503);
});
test("invalid, oversized and repeated page parameters fail before reading", async t => {
  let calls = 0;
  const url = await fixture(t, async () => { calls++; return []; });
  for (const query of ["limit=0", "limit=101", "limit=1.5", "limit=-1", "limit=01", "limit=1&limit=2", "after=x", "after=room1&after=room2", "after=" + "a".repeat(65)]) {
    assert.equal((await fetch(`${url}?${query}`, { headers })).status, 400, query);
  }
  assert.equal(calls, 0);
});
test("keyset pages expose only room IDs and look ahead by one", async t => {
  const calls: unknown[] = [];
  const url = await fixture(t, async (after, limit) => {
    calls.push([after, limit]);
    return [{ id: "aaaa", passwordHash: "never-expose" }, { id: "bbbb" }, { id: "cccc" }].filter(row => row.id > after).slice(0, limit);
  });
  const first = await fetch(`${url}?limit=2`, { headers });
  assert.equal(first.headers.get("cache-control"), "no-store");
  assert.deepEqual(await first.json(), { rooms: [{ roomId: "aaaa" }, { roomId: "bbbb" }], nextCursor: "bbbb" });
  assert.deepEqual(await (await fetch(`${url}?limit=2&after=bbbb`, { headers })).json(), { rooms: [{ roomId: "cccc" }], nextCursor: null });
  assert.deepEqual(calls, [["", 3], ["bbbb", 3]]);
});
test("empty inventory is explicit; database failure is not an empty list", async t => {
  let fail = false;
  const url = await fixture(t, async () => { if (fail) throw new Error("private db detail"); return []; });
  assert.deepEqual(await (await fetch(url, { headers })).json(), { rooms: [], nextCursor: null });
  fail = true;
  const response = await fetch(url, { headers });
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: "Room discovery unavailable" });
});

test('mixed-case inventory cursors remain byte-exact across pages', async t => {
  const ids = ['AbCdEfGhIjKlMn01', 'abCdEfGhIjKlMn01', 'river372'];
  const cursors: string[] = [];
  const url = await fixture(t, async (after, limit) => {
    cursors.push(after); return ids.filter(id => id > after).slice(0, limit).map(id => ({id}));
  });
  let after = ''; const found: string[] = [];
  for (const id of ids) {
    const r = await fetch(`${url}?limit=1&after=${encodeURIComponent(after)}`, {headers});
    assert.equal(r.status, 200); const p = await r.json();
    assert.deepEqual(p.rooms, [{roomId:id}]); found.push(p.rooms[0].roomId);
    assert.equal(p.nextCursor, id === ids.at(-1) ? null : id);
    after = p.nextCursor ?? '';
  }
  assert.deepEqual(found, ids); assert.deepEqual(cursors, ['', ids[0], ids[1]]);
});
