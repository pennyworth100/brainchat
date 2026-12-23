import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fork } from "node:child_process";
import { once } from "node:events";
import { CursorStore } from "../src/cursor-store.js";

function worker(t, file, mode, fixture = "crash-worker.mjs") {
  const child = fork(new URL(`./fixtures/${fixture}`, import.meta.url), [file, mode],
    { stdio: ["ignore", "ignore", "inherit", "ipc"] });
  const exited = once(child, "exit");
  const message = Promise.race([
    once(child, "message").then(([value]) => value),
    exited.then(([code, signal]) => { throw new Error(`Worker exited before message: ${code}/${signal}`); }),
  ]);
  const deadline = setTimeout(() => child.kill("SIGKILL"), 5000);
  t.after(async () => {
    clearTimeout(deadline);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
  });
  return { child, message, exited };
}

test("SIGKILL preserves committed progress and a new process catches up pending events", {
  skip: process.platform === "win32", timeout: 15000,
}, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "dimle-process-restart-"));
  // Register cleanup last so child shutdown always precedes removing its state.
  const file = path.join(directory, "cursors.json");
  try {
    const initial = new CursorStore(file);
    await initial.set("fixture-crash", 10);
    await initial.set("fixture-other", 70);
    const paused = worker(t, file, "pause");
    assert.deepEqual(await paused.message, { paused: 12, dispatched: [11] });
    assert.equal(await new CursorStore(file).get("fixture-crash"), 11);
    assert.equal(paused.child.kill("SIGKILL"), true);
    assert.deepEqual(await paused.exited, [null, "SIGKILL"]);
    const afterKill = new CursorStore(file);
    assert.equal(await afterKill.get("fixture-crash"), 11);
    assert.equal(await afterKill.get("fixture-other"), 70);

    const resumed = worker(t, file, "resume");
    assert.deepEqual(await resumed.message, {
      dispatched: [12, 13],
      first: { bootstrapped: false, processed: 2, cursor: 13 },
      second: { bootstrapped: false, processed: 0, cursor: 13 },
    });
    assert.deepEqual(await resumed.exited, [0, null]);
    const restored = new CursorStore(file);
    assert.equal(await restored.get("fixture-crash"), 13);
    assert.equal(await restored.get("fixture-other"), 70);
  } finally {
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
  }
});

// Characterize the two send/cursor crash windows using the production stores.
for (const status of ["sent", "sending"]) {
  test(`SIGKILL after effect with ${status} fence never blindly repeats the effect`, {
    skip: process.platform === "win32", timeout: 15000,
  }, async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "dimle-delivery-crash-"));
    const file = path.join(directory, "cursors.json");
    const effects = () => fs.readFile(path.join(directory, "effects.log"), "utf8");
    const fence = () => fs.readFile(path.join(directory, "replies/reply-fixture-crash-11-0.json"), "utf8").then(JSON.parse);
    try {
      await new CursorStore(file).set("fixture-crash", 10);
      const paused = worker(t, file, status, "delivery-crash-worker.mjs");
      assert.deepEqual(await paused.message, { paused: status });
      assert.equal(await effects(), "11\n");
      assert.equal((await fence()).status, status);
      assert.equal(await new CursorStore(file).get("fixture-crash"), 10);
      assert.equal(paused.child.kill("SIGKILL"), true);
      assert.deepEqual(await paused.exited, [null, "SIGKILL"]);

      // Changed model output must not overwrite either fence or acknowledge the event.
      const fenceFile = path.join(directory, "replies/reply-fixture-crash-11-0.json");
      const originalFence = await fs.readFile(fenceFile, "utf8");
      const originalCursor = await fs.readFile(file, "utf8");
      for (let attempt = 0; attempt < 2; attempt++) {
        const changed = worker(t, file, "changed", "delivery-crash-worker.mjs");
        assert.deepEqual(await changed.message, {
          error: "Delivery payload changed; manual reconciliation required",
        });
        assert.deepEqual(await changed.exited, [0, null]);
        assert.equal(await effects(), "11\n");
        assert.equal(await fs.readFile(fenceFile, "utf8"), originalFence);
        assert.equal(await fs.readFile(file, "utf8"), originalCursor);
      }

      // Two fresh processes prove the original payload's fence still works.
      for (let attempt = 0; attempt < 2; attempt++) {
        const resumed = worker(t, file, "resume", "delivery-crash-worker.mjs");
        assert.deepEqual(await resumed.message, status === "sent"
          ? { result: { bootstrapped: false, processed: attempt === 0 ? 1 : 0, cursor: 11 } }
          : { error: "Uncertain delivery; manual reconciliation required" });
        assert.deepEqual(await resumed.exited, [0, null]);
        assert.equal(await effects(), "11\n");
        assert.equal((await fence()).status, status);
        assert.equal(await new CursorStore(file).get("fixture-crash"), status === "sent" ? 11 : 10);
      }
      if (status === "sending") {
        // A blocked room comes first; the same event ID in another room is independent.
        await new CursorStore(file).set("fixture-healthy", 10);
        for (let attempt = 0; attempt < 2; attempt++) {
          const isolated = worker(t, file, "isolated", "delivery-crash-worker.mjs");
          assert.deepEqual(await isolated.message, { result: {
            polls: [{ roomId: "fixture-healthy", bootstrapped: false,
              processed: attempt === 0 ? 1 : 0, cursor: 11 }],
            errors: ["Uncertain delivery; manual reconciliation required"],
          } });
          assert.deepEqual(await isolated.exited, [0, null]);
          assert.equal(await effects(), "11\n11\n");
          assert.equal(await fs.readFile(fenceFile, "utf8"), originalFence);
          const cursors = new CursorStore(file);
          assert.equal(await cursors.get("fixture-crash"), 10);
          assert.equal(await cursors.get("fixture-healthy"), 11);
          const healthyFence = JSON.parse(await fs.readFile(path.join(directory,
            "replies/reply-fixture-healthy-11-0.json"), "utf8"));
          assert.equal(healthyFence.status, "sent");
        }
      }
    } finally {
      t.after(() => fs.rm(directory, { recursive: true, force: true }));
    }
  });
}
