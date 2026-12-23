import assert from "node:assert/strict";
import test from "node:test";
import { activateSubscription } from "./subscription-activation";

function fixture({ existing = false, fail = "" } = {}) {
  const calls: { sql: string; values?: string[] }[] = [];
  let releases = 0;
  const pool = { async connect() { return {
    async query(sql: string, values?: string[]) {
      calls.push({ sql, values });
      if (fail && sql.startsWith(fail)) throw new Error("simulated database failure");
      return { rowCount: existing && sql.startsWith("INSERT INTO agent_subscriptions ") ? 0 : 1 };
    },
    release() { releases++; },
  }; } };
  return { pool, calls, releases: () => releases };
}

test("new boundary locks writers before snapshot and commits both records", async () => {
  const f = fixture();
  assert.deepEqual(await activateSubscription(f.pool, "elon", "global-staging"), { created: true });
  const sql = f.calls.map(call => call.sql);
  assert.equal(sql[0], "BEGIN ISOLATION LEVEL READ COMMITTED");
  assert.ok(sql.indexOf("LOCK TABLE rooms, messages IN SHARE MODE") < sql.findIndex(s => s.startsWith("INSERT INTO agent_subscription_rooms")));
  assert.ok(sql.some(s => s.includes("creation_token_hash IS NULL")));
  assert.equal(sql.at(-1), "COMMIT");
  for (const call of f.calls.filter(c => c.sql.startsWith("INSERT"))) {
    assert.deepEqual(call.values, ["elon", "global-staging"]);
    assert.ok(!call.sql.includes("global-staging"));
  }
  assert.equal(f.releases(), 1);
});
test("retry of committed activation does not recapture baselines or lock message writers", async () => {
  const f = fixture({ existing: true });
  assert.deepEqual(await activateSubscription(f.pool, "elon", "global-staging"), { created: false });
  assert.ok(!f.calls.some(c => c.sql.startsWith("LOCK") || c.sql.includes("INSERT INTO agent_subscription_rooms")));
  assert.equal(f.calls.at(-1)?.sql, "COMMIT");
  assert.equal(f.releases(), 1);
});
for (const fail of ["LOCK TABLE", "INSERT INTO agent_subscription_rooms", "COMMIT"]) {
  test(`failure at ${fail} rolls back and releases, never reports success`, async () => {
    const f = fixture({ fail });
    await assert.rejects(activateSubscription(f.pool, "elon", "global-staging"), /simulated/);
    assert.equal(f.calls.at(-1)?.sql, "ROLLBACK");
    assert.equal(f.releases(), 1);
  });
}
test("invalid identity rejected before connecting", async () => {
  const f = fixture();
  for (const [account, sub] of [["", "ok"], ["Elon", "ok"], ["elon", "bad/id"], ["elon", "x".repeat(129)]]) {
    await assert.rejects(activateSubscription(f.pool, account, sub), /Invalid/);
  }
  assert.equal(f.calls.length, 0);
  assert.equal(f.releases(), 0);
});
