import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {CursorStore} from '../src/cursor-store.js';
import {runDimleMonitor} from '../src/monitor.js';
import {DeliveryPendingError} from '../src/delivery-pending.js';

async function harness(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dimle-discovery-'));
  t.after(() => fs.rm(dir, {recursive:true, force:true}));
  const file = path.join(dir,'cursors.json');
  const controller = new AbortController();
  t.after(() => controller.abort());
  const store = new CursorStore(file);
  const options = {signal:controller.signal, cursorStore:store, ownUsername:'Elon',
    pollMs:500, dispatch:async()=>{}, client:{getMessages:async()=>[]}};
  return {file,store,controller,options};
}
test('new room dispatches message already present before first discovery', async t => {
  const {store,controller,options} = await harness(t);
  const sent=[];
  await runDimleMonitor({...options,getRooms:async()=>[{roomId:'newroom',initialCursor:0}],
    client:{getMessages:async(room,after)=>{assert.equal(after,0);return [{id:12,username:'Alfred',message:'hello'}]}},
    dispatch:async e=>sent.push(e),onPoll:()=>controller.abort()});
  assert.equal(sent.length,1); assert.equal(sent[0].roomId,'newroom');
  assert.equal(await store.get('newroom'),12);
});
test('existing cursor wins over provider baseline, including after restart', async t => {
  const {file,store,controller,options} = await harness(t);
  await store.set('river372',215);
  const restarted=new CursorStore(file);
  let after;
  await runDimleMonitor({...options,cursorStore:restarted,
    getRooms:async()=>[{roomId:'river372',initialCursor:0}],
    client:{getMessages:async(r,a)=>{after=a;return []}},onPoll:()=>controller.abort()});
  assert.equal(after,215); assert.equal(await restarted.get('river372'),215);
});
test('case-distinct discovered rooms dispatch exactly and persist separate cursors without resetting river372', async t => {
  const {file,store,controller,options} = await harness(t);
  await store.set('river372',215);
  const restarted = new CursorStore(file);
  const mixedRoom = 'AbC9dEf0GhI1jKl2';
  const lowerRoom = 'abc9def0ghi1jkl2';
  const rooms = [
    {roomId:'river372',initialCursor:0},
    {roomId:mixedRoom,initialCursor:7},
    {roomId:lowerRoom,initialCursor:40},
  ];
  const messages = new Map([
    ['river372',[]],
    [mixedRoom,[{id:12,username:'Alfred',message:'mixed-case room'}]],
    [lowerRoom,[{id:43,username:'Alfred',message:'lowercase room'}]],
  ]);
  const fetches=[],dispatched=[],polled=[],errors=[];
  await runDimleMonitor({...options,cursorStore:restarted,getRooms:async()=>rooms,
    client:{getMessages:async(roomId,after)=>{
      fetches.push([roomId,after]);
      assert.ok(messages.has(roomId),'must fetch the exact discovered room ID');
      return messages.get(roomId);
    }},
    dispatch:async e=>dispatched.push(e),
    onPoll:roomId=>{polled.push(roomId);if(polled.length===rooms.length)controller.abort()},
    onPollError:error=>{errors.push(error);controller.abort()},
  });
  assert.deepEqual(errors,[]);
  assert.deepEqual(fetches,[['river372',215],[mixedRoom,7],[lowerRoom,40]]);
  assert.deepEqual(polled,['river372',mixedRoom,lowerRoom]);
  assert.deepEqual(dispatched,[
    {id:12,username:'Alfred',message:'mixed-case room',roomId:mixedRoom,recentContext:[]},
    {id:43,username:'Alfred',message:'lowercase room',roomId:lowerRoom,recentContext:[]},
  ]);
  assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')),
    {river372:215,[mixedRoom]:12,[lowerRoom]:43});
  const persisted = new CursorStore(file);
  assert.equal(await persisted.get('river372'),215);
  assert.equal(await persisted.get(mixedRoom),12);
  assert.equal(await persisted.get(lowerRoom),43);
});
test('refresh discovers another room on a later round', async t => {
  const {store,controller,options} = await harness(t);
  let rounds=0;const dispatched=[];
  await runDimleMonitor({...options,
    getRooms:async()=>++rounds===1?[]:[{roomId:'laterroom',initialCursor:0}],
    client:{getMessages:async()=>[{id:33,username:'Alfred',message:'created before discovery'}]},
    dispatch:async e=>dispatched.push(e.id),onPoll:()=>controller.abort()});
  assert.equal(rounds,2);assert.deepEqual(dispatched,[33]);assert.equal(await store.get('laterroom'),33);
});
for (const [label,rooms] of [
  ['missing baseline',[{roomId:'newroom'}]],
  ['duplicate room',[{roomId:'newroom',initialCursor:0},{roomId:'newroom',initialCursor:5}]],
  ['invalid later entry',[{roomId:'newroom',initialCursor:0},{roomId:'../bad',initialCursor:0}]],
]) test(label+' fails before state mutation',async t=>{
  const {store,controller,options}=await harness(t);let errors=0,fetches=0;
  await runDimleMonitor({...options,getRooms:async()=>rooms,
    client:{getMessages:async()=>{fetches++;return []}},
    onPollError:()=>{errors++;controller.abort()}});
  assert.equal(errors,1);assert.equal(fetches,0);assert.equal(await store.get('newroom'),null);
});
test('discovery failure retains existing state and dispatches nothing',async t=>{
  const {store,controller,options}=await harness(t);await store.set('river372',215);
  let errors=0;
  await runDimleMonitor({...options,getRooms:async()=>{throw Error('offline')},
    onPollError:()=>{errors++;controller.abort()},
    dispatch:()=>assert.fail('must not dispatch')});
  assert.equal(errors,1);assert.equal(await store.get('river372'),215);
});
test('pending task in one room does not stop another room in the round',async t=>{
  const {store,controller,options}=await harness(t);const seen=[];
  await runDimleMonitor({...options,
    getRooms:async()=>[{roomId:'roomone',initialCursor:0},{roomId:'roomtwo',initialCursor:0}],
    client:{getMessages:async r=>[{id:r==='roomone'?1:2,username:'Alfred',message:'hello'}]},
    dispatch:async e=>{seen.push(e.roomId);if(e.roomId==='roomone')throw new DeliveryPendingError()},
    onPoll:r=>{if(r==='roomtwo')controller.abort()}});
  assert.deepEqual(seen,['roomone','roomtwo']);assert.equal(await store.get('roomone'),0);
  assert.equal(await store.get('roomtwo'),2);
});
test('abort during discovery does not initialize a new cursor',async t=>{
  const {store,controller,options}=await harness(t);
  await runDimleMonitor({...options,getRooms:async()=>{controller.abort();return [{roomId:'newroom',initialCursor:0}]}});
  assert.equal(await store.get('newroom'),null);
});
