import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { APP_VERSION } from "./app-version";
import { GET } from "../app/api/version/route";

test("UI and version endpoint use the release version, with synchronized lockfile", async () => {
  const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
  const lock = JSON.parse(readFileSync(new URL("../../package-lock.json", import.meta.url), "utf8"));
  assert.match(APP_VERSION, /^\d+\.\d+\.\d+$/);
  assert.equal(APP_VERSION, pkg.version);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[""].version, pkg.version);
  assert.deepEqual(await GET().json(), { version: pkg.version });
  const room = readFileSync(new URL("../app/room/page.tsx", import.meta.url), "utf8");
  assert.ok(room.includes("v{APP_VERSION}"));
  assert.doesNotMatch(room, /v\d+\.\d+\.\d+/);
});
