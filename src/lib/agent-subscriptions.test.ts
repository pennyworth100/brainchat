import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import express from "express";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { createAgentSubscriptionsRouter, type SubscriptionBackend } from "./agent-subscriptions";

const principals = [
  { accountId: "elon", username: "Elon", key: "synthetic-elon-key" },
  { accountId: "other", username: "Other", key: "synthetic-other-key" },
];
const headers = { "x-api-key": principals[0].key, "content-type": "application/json" };
async function fixture(t: TestContext, backend: SubscriptionBackend, configured = true) {
  const app = express(); app.use(express.json());
  app.use("/api/agent/subscriptions", createAgentSubscriptionsRouter(configured ? principals : [], backend));
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/agent/subscriptions`;
}
const failBackend: SubscriptionBackend = {
  activate: async () => { throw Error("must not access db"); },
  rooms: async () => { throw Error("must not access db"); },
};
test("subscription activation and inventory authenticate before accessing storage", async t => {
  const base = await fixture(t, failBackend);
  for (const key of ["", "wrong"]) for (const [suffix, method] of [["activate", "POST"], ["rooms", "GET"]]) {
    assert.equal((await fetch(`${base}/sub/${suffix}`, {method, headers: {"x-api-key":key}})).status, 401);
  }
});
test("unconfigured subscription service fails closed", async t => {
  const base = await fixture(t, failBackend, false);
  assert.equal((await fetch(base+"/sub/activate", {method:"POST",headers})).status, 503);
});
test("activation binds authenticated account and retries preserve its boundary", async t => {
  const keys = new Set<string>(); const calls: string[][] = [];
  const base = await fixture(t, { ...failBackend, activate: async (a,s) => {
    calls.push([a,s]); const key=a+":"+s; const created=!keys.has(key); keys.add(key); return {created};
  }});
  for (const created of [true,false]) {
    const r=await fetch(base+"/existing-sub/activate", {method:"POST", headers,body:JSON.stringify({accountId:"other"})});
    assert.equal(r.status,200); assert.equal(r.headers.get("cache-control"),"no-store");
    assert.deepEqual(await r.json(),{created});
  }
  const r=await fetch(base+"/existing-sub/activate", {method:"POST",headers:{"x-api-key":principals[1].key}});
  assert.deepEqual(await r.json(),{created:true});
  assert.deepEqual(calls,[["elon","existing-sub"],["elon","existing-sub"],["other","existing-sub"]]);
});
test("invalid identities and page parameters do not access storage", async t => {
  const base=await fixture(t,failBackend);
  assert.equal((await fetch(base+"/bad%20id/activate",{method:"POST",headers})).status,400);
  for (const q of ["limit=0","limit=101","limit=01","limit=1&limit=2","after=x","after=aaaa&after=bbbb"]) {
    assert.equal((await fetch(base+"/sub/rooms?"+q,{headers})).status,400);
  }
});
test("discovery requires the authenticated account's own activation",async t=>{
  const base=await fixture(t,{...failBackend,rooms:async(a)=>a==="elon"?[]:null});
  assert.deepEqual(await(await fetch(base+"/sub/rooms",{headers})).json(),{rooms:[],nextCursor:null});
  assert.equal((await fetch(base+"/sub/rooms",{headers:{"x-api-key":principals[1].key}})).status,409);
});
test("discovery exposes bounded baselines and no other storage columns",async t=>{
  const calls: unknown[]=[];
  const base=await fixture(t,{...failBackend,rooms:async(a,s,after,limit)=>{
    calls.push([a,s,after,limit]); return [{roomId:"aaaa",initialCursor:215,private:"no"},{roomId:"bbbb",initialCursor:0},{roomId:"cccc",initialCursor:0}].filter(r=>r.roomId>after).slice(0,limit);
  }});
  const r=await fetch(base+"/sub/rooms?limit=2",{headers});
  assert.equal(r.headers.get("cache-control"),"no-store");
  assert.deepEqual(await r.json(),{rooms:[{roomId:"aaaa",initialCursor:215},{roomId:"bbbb",initialCursor:0}],nextCursor:"bbbb"});
  assert.deepEqual(await(await fetch(base+"/sub/rooms?after=bbbb&limit=2",{headers})).json(),{rooms:[{roomId:"cccc",initialCursor:0}],nextCursor:null});
  assert.deepEqual(calls,[["elon","sub","",3],["elon","sub","bbbb",3]]);
});
test("storage errors never become an empty scope or successful activation",async t=>{
  const base=await fixture(t,failBackend);
  for(const [suffix,method] of [["activate","POST"],["rooms","GET"]]){
    const r=await fetch(base+"/sub/"+suffix,{method,headers});
    assert.equal(r.status,503); assert.ok(!JSON.stringify(await r.json()).includes("must not access"));
  }
});

test('mixed-case subscription cursors and baselines are not normalized', async t => {
  const ids = ['AbCdEfGhIjKlMn01', 'abCdEfGhIjKlMn01', 'river372'];
  const seen: string[] = [];
  const base = await fixture(t, {...failBackend, rooms:async (account, sub, after, limit) => {
    assert.equal(account, 'elon'); assert.equal(sub, 'sub'); seen.push(after);
    return ids.map((roomId, i) => ({roomId, initialCursor:i+215})).filter(r => r.roomId > after).slice(0,limit);
  }});
  let after = '';
  for (const [i,id] of ids.entries()) {
    const r=await fetch(base+'/sub/rooms?limit=1&after='+encodeURIComponent(after), {headers});
    assert.equal(r.status,200); const p=await r.json();
    assert.deepEqual(p.rooms,[{roomId:id,initialCursor:i+215}]);
    assert.equal(p.nextCursor,i===ids.length-1?null:id); after=p.nextCursor??'';
  }
  assert.deepEqual(seen,['',ids[0],ids[1]]);
});
