import assert from "node:assert/strict";
import test from "node:test";
import { createDimleClient, parseDimleTarget } from "../src/client.js";

test("client authenticates reads and sends an idempotency key without a username", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    return new Response(JSON.stringify(
      options.method === "POST"
        ? { ok: true, message: { id: 42 }, deduplicated: false }
        : { messages: [{ id: 41 }] }
    ), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const client = createDimleClient({ baseUrl: "https://dimle.test/", apiKey: "secret-key-123456" });
    assert.deepEqual(await client.getMessages("spoon651", 40), [{ id: 41 }]);
    await client.sendMessage({ roomId: "spoon651", text: "hello", clientMessageId: "stable-1" });
    assert.equal(calls[0].options.headers["x-api-key"], "secret-key-123456");
    const sent = JSON.parse(calls[1].options.body);
    assert.deepEqual(sent, { roomId: "spoon651", message: "hello", clientMessageId: "stable-1" });
    assert.equal("username" in sent, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("targets are normalized and insecure remote URLs are rejected", () => {
  assert.equal(parseDimleTarget("room:SPOON651"), "spoon651");
  assert.throws(() => parseDimleTarget("../bad"), /Invalid/);
  assert.throws(
    () => createDimleClient({ baseUrl: "http://dimle.test", apiKey: "secret-key-123456" }),
    /HTTPS/
  );
});

test("target normalization lowercases only human-readable room codes", () => {
  for (const [target, expected] of [
    ["RIVER372", "river372"],
    ["room:RIVER372", "river372"],
    ["room:CAT123", "cat123"],
    ["room:LAKE456", "lake456"],
    ["room:  RIVER372  ", "river372"],
    ["AB123", "AB123"],
    ["ABCDEF123", "ABCDEF123"],
    ["RIVER37", "RIVER37"],
    ["RIVER3720", "RIVER3720"],
    ["RIVER372X", "RIVER372X"],
    ["Team_Room-01", "Team_Room-01"],
  ]) {
    assert.equal(parseDimleTarget(target), expected, target);
  }
});

test("case-distinct random 16-character targets retain their exact IDs", () => {
  const roomIds = ["AbC9dEf0GhI1jKl2", "abc9def0ghi1jkl2"];
  for (const roomId of roomIds) {
    assert.equal(roomId.length, 16);
    assert.equal(parseDimleTarget(roomId), roomId);
    assert.equal(parseDimleTarget(`room:${roomId}`), roomId);
    assert.equal(parseDimleTarget(`room:  ${roomId}  `), roomId);
  }
  assert.notEqual(parseDimleTarget(roomIds[0]), parseDimleTarget(roomIds[1]));
});

test("target parsing still rejects invalid paths and separators", () => {
  for (const target of [
    "../bad", "room:../river372", "river372/other", "river372\\other",
    "river372:other", "room:room:river372", "river372?after=0",
    "river372#fragment", "river 372", "river372%2Fother", "river372\nother",
    "", "abc", "a".repeat(65),
  ]) {
    assert.throws(() => parseDimleTarget(target), /Invalid Dimle room target/, target);
  }
});

async function withFetch(body, run, status = 200) {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({url:String(url), options});
    return new Response(typeof body === 'string' ? body : JSON.stringify(body),
      {status, headers:{"content-type":"application/json"}});
  };
  try { await run(createDimleClient({baseUrl:"https://dimle.test",apiKey:"fixture-secret"}), calls); }
  finally { globalThis.fetch = originalFetch; }
}

for (const created of [true,false]) test("subscription activation is authenticated and accepts created="+created, async () => {
  await withFetch({created}, async (client,calls) => {
    assert.deepEqual(await client.activateSubscription("elon-staging-river372"),{created});
    assert.equal(calls.length,1);
    assert.equal(calls[0].url,"https://dimle.test/api/agent/subscriptions/elon-staging-river372/activate");
    assert.equal(calls[0].options.method,"POST");
    assert.equal(calls[0].options.headers["x-api-key"],"fixture-secret");
    assert.equal(calls[0].options.redirect,"error");
    assert.equal(calls[0].options.body,undefined);
    assert.ok(calls[0].options.signal instanceof AbortSignal);
  });
});

test("subscription discovery sends authenticated pagination and retains initialCursor", async () => {
  const body={rooms:[{roomId:"river372",initialCursor:215}],nextCursor:"river372"};
  await withFetch(body,async(client,calls)=>{
    assert.deepEqual(await client.getSubscriptionRooms("elon-staging-river372"),body);
    assert.deepEqual(await client.getSubscriptionRooms("elon-staging-river372",{after:"river372",limit:50}),body);
    const first=new URL(calls[0].url),second=new URL(calls[1].url);
    assert.equal(first.pathname,"/api/agent/subscriptions/elon-staging-river372/rooms");
    assert.equal(first.searchParams.get("after"),"");assert.equal(first.searchParams.get("limit"),"100");
    assert.equal(second.searchParams.get("after"),"river372");assert.equal(second.searchParams.get("limit"),"50");
    for(const call of calls) {
      assert.equal(call.options.headers["x-api-key"],"fixture-secret");
      assert.equal(call.options.redirect,"error");
    }
  });
});

test("subscription discovery preserves case-distinct room IDs and reuses uppercase pagination byte-exact", async () => {
  const roomId = "AbC9dEf0GhI1jKl2";
  const body = {
    rooms: [{roomId, initialCursor: 17}, {roomId: roomId.toLowerCase(), initialCursor: 31}],
    nextCursor: roomId,
  };
  await withFetch(body, async (client, calls) => {
    const first = await client.getSubscriptionRooms("fixture");
    assert.deepEqual(first, body);
    const next = await client.getSubscriptionRooms("fixture", {after: first.nextCursor, limit: 50});
    assert.deepEqual(next, body);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, "https://dimle.test/api/agent/subscriptions/fixture/rooms?after=&limit=100");
    assert.equal(calls[1].url, `https://dimle.test/api/agent/subscriptions/fixture/rooms?after=${roomId}&limit=50`);
    for (const call of calls) {
      assert.equal(call.options.headers["x-api-key"], "fixture-secret");
      assert.equal(call.options.redirect, "error");
    }
  });
});

test("empty terminal discovery page remains a valid page",async()=>{
  await withFetch({rooms:[],nextCursor:null},async client=>{
    assert.deepEqual(await client.getSubscriptionRooms("fixture"),{rooms:[],nextCursor:null});
  });
});

for(const body of [{},{created:1},null,"not JSON"]) test("activation rejects malformed response "+JSON.stringify(body),async()=>{
  await withFetch(body,async client=>{await assert.rejects(client.activateSubscription("fixture"),/activation response/);});
});

for(const [label,body] of [
  ["missing rooms",{nextCursor:null}],
  ["missing pagination",{rooms:[]}],
  ["invalid cursor",{rooms:[],nextCursor:"../room"}],
  ["missing baseline",{rooms:[{roomId:"newroom"}],nextCursor:null}],
  ["negative baseline",{rooms:[{roomId:"newroom",initialCursor:-1}],nextCursor:null}],
  ["fractional baseline",{rooms:[{roomId:"newroom",initialCursor:1.5}],nextCursor:null}],
  ["invalid room path",{rooms:[{roomId:"new/room",initialCursor:0}],nextCursor:null}],
  ["invalid room separator",{rooms:[{roomId:"new\\room",initialCursor:0}],nextCursor:null}],
  ["invalid cursor separator",{rooms:[],nextCursor:"new\\room"}],
  ["null",null],
  ["invalid JSON","not JSON"],
  ["oversized page",{rooms:Array.from({length:101},()=>({roomId:"newroom",initialCursor:0})),nextCursor:null}],
]) test("subscription discovery rejects "+label,async()=>{
  await withFetch(body,async client=>{await assert.rejects(client.getSubscriptionRooms("fixture"),/page response/);});
});

test("invalid discovery inputs and legacy API fail before network calls",async()=>{
  await withFetch({},async(client,calls)=>{
    for(const id of ["../bad","",null,"a".repeat(129)]) {
      await assert.rejects(client.activateSubscription(id),/subscription ID/);
      await assert.rejects(client.getSubscriptionRooms(id),/subscription ID/);
    }
    for(const options of [{after:"../bad"},{after:"room/path"},{after:"room\\path"},{after:"room:path"},{after:3},{limit:0},{limit:101},{limit:1.5},{limit:"100"}]) {
      await assert.rejects(client.getSubscriptionRooms("fixture",options),/page request/);
    }
    const legacy=createDimleClient({baseUrl:"https://dimle.test",apiKey:"fixture-secret",legacyApi:true});
    await assert.rejects(legacy.activateSubscription("fixture"),/legacyApi/);
    await assert.rejects(legacy.getSubscriptionRooms("fixture"),/legacyApi/);
    assert.equal(calls.length,0);
  });
});

test("discovery and activation preserve HTTP errors rather than substituting empty state",async()=>{
  await withFetch({error:"Unauthorized"},async client=>{
    await assert.rejects(client.activateSubscription("fixture"),{status:401,message:"Unauthorized"});
    await assert.rejects(client.getSubscriptionRooms("fixture"),{status:401,message:"Unauthorized"});
  },401);
});
