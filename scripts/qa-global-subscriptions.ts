/** Mutating integration regression: isolated loopback application only. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { io, type Socket } from "socket.io-client";

async function main() {
  const base = process.env.QA_BASE_URL || "http://127.0.0.1:3302";
  assert.equal(new URL(base).hostname, "127.0.0.1", "Isolated loopback application required");
  const headers = {"x-api-key":"ci-elon-key-123456","content-type":"application/json"};
  const sub = "global-qa-" + randomUUID();
  const root = base + "/api/agent/subscriptions/" + sub;
  const sockets: Socket[] = [];
  const sentTimes = new Map<number, number>();
  async function configure() {
    const r = await fetch(base+"/api/rooms",{method:"POST"}); assert.equal(r.status,201);
    const room = await r.json() as {roomId:string;creationToken:string};
    const socket = io(base); sockets.push(socket);
    await new Promise<void>((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error("room join timeout")),5000);
      socket.once("room-snapshot",()=>{clearTimeout(timer);resolve();});
      socket.once("join-error",(e:string)=>{clearTimeout(timer);reject(Error(e));});
      socket.emit("join-room",{...room,username:"synthetic-human",password:"qa-only"});
    });
    return {id:room.roomId,socket};
  }
  async function send(room:{id:string;socket:Socket},text:string) {
    const r=await room.socket.timeout(5000).emitWithAck("send-message",{roomId:room.id,message:text});
    assert.ok(r.message?.id); sentTimes.set(r.message.id, r.message.ts);
    assert.ok(Math.abs(r.message.ts-Date.now()) < 5000, "Stored timestamp must be current UTC");
    return r.message.id as number;
  }
  async function inventory() {
    const result=new Map<string,number>(); let after=""; const seen=new Set<string>();
    do {
      const r=await fetch(root+"/rooms?limit=1&after="+after,{headers}); assert.equal(r.status,200);
      const page=await r.json() as {rooms:{roomId:string;initialCursor:number}[];nextCursor:string|null};
      for(const room of page.rooms){assert.ok(!result.has(room.roomId));result.set(room.roomId,room.initialCursor);}
      if(!page.nextCursor)break;
      assert.ok(!seen.has(page.nextCursor));seen.add(page.nextCursor);after=page.nextCursor;
    } while(true);
    return result;
  }
  try {
    const a=await configure(), b=await configure();
    const oldA=await send(a,"old alpha"),oldB=await send(b,"old bravo");
    assert.equal((await fetch(root+"/rooms",{headers})).status,409);
    const activate=await fetch(root+"/activate",{method:"POST",headers});assert.equal(activate.status,200);
    assert.deepEqual(await activate.json(),{created:true});
    const initial=await inventory(); assert.equal(initial.get(a.id),oldA);assert.equal(initial.get(b.id),oldB);
    const markers=await Promise.all([send(a,"Elon simultaneous A"),send(b,"Elon simultaneous B")]);
    const c=await configure();
    const immediate=await send(c,"Elon immediate before first discovery");
    // No discovery was performed between room creation and its first message.
    const discovered=await inventory(); assert.equal(discovered.get(c.id),0);
    assert.equal(discovered.get(a.id),oldA);assert.equal(discovered.get(b.id),oldB);
    for(const [room,id] of [[a,markers[0]],[b,markers[1]],[c,immediate]] as const){
      const r=await fetch(base+"/api/messages/"+room.id+"?afterId="+discovered.get(room.id),{headers});
      assert.equal(r.status,200);const body=await r.json();
      assert.deepEqual(body.messages.map((m:{id:number})=>m.id),[id]);
      assert.equal(body.messages[0].ts,sentTimes.get(id),"Send and history timestamp must agree");
    }
    assert.deepEqual(await(await fetch(root+"/activate",{method:"POST",headers})).json(),{created:false});
    assert.deepEqual(await inventory(),discovered);
    assert.equal((await fetch(root+"/rooms",{headers:{"x-api-key":"ci-alfred-key"}})).status,409);
    assert.equal((await fetch(root+"/rooms")).status,401);
    console.log("PASS real application/DB: durable activation, paginated discovery, two rooms, immediate third-room message, retry and account isolation");
  } finally {for(const socket of sockets)socket.disconnect();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
