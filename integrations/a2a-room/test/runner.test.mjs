import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {TaskState} from '@a2a-js/sdk';
import {createSubscriptionRunner, discoverSubscriptionRooms, validateRunnerConfig} from '../runner.mjs';

const subscriptionId = 'elon-staging-river372';
const excluded = ['storm935', 'spoon651'];
const page = rooms => ({rooms, nextCursor:null});
const room = (roomId, initialCursor = 0) => ({roomId, initialCursor});
const event = (id, message = 'Elon marker', roomId) => ({id, username:'Fixture', message, ...(roomId ? {roomId} : {})});

async function fixture(t, overrides = {}) {
  const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dimle-global-runner-'));
  t.after(() => fs.rm(stateDir, {recursive:true, force:true}));
  const controller = new AbortController();
  t.after(() => controller.abort());
  const config = {baseUrl:'https://staging.dimle.test', discovery:'global',
    subscriptionId, stateDir, username:'Elon', mentionPattern:'Elon', pollMs:500,
    excludeRooms:excluded, ...overrides};
  const submissions = [], reads = [], replies = [], activations = [];
  const client = {
    activateSubscription:async id => {activations.push(id); return {created:false};},
    getSubscriptionRooms:async () => page([room('river372')]),
    getMessages:async (roomId, after) => {reads.push({roomId, after}); return [];},
    sendMessage:async reply => {replies.push(reply); return {ok:true};},
  };
  const transport = {
    sendMessage:async request => {
      submissions.push(request);
      const payload = JSON.parse(request.message.parts[0].content.value);
      return {parts:[{text:'Reply for '+payload.roomId}]};
    },
    getTask:async () => assert.fail('No retained task expected'),
  };
  const make = () => createSubscriptionRunner({config, client, transport});
  return {stateDir, controller, config, submissions, reads, replies, activations, client, transport, make};
}

test('global first marker is delivered immediately with same-room context and reply routes', async t => {
  const f = await fixture(t);
  f.client.getSubscriptionRooms = async () => page([room('newroom'), room('river372',215)]);
  const events = {
    newroom:[event(209,'newroom history','newroom'),event(217,'Elon first marker','newroom')],
    river372:[event(210,'river-only history','river372'),event(216,'Elon river marker','river372')],
  };
  f.client.getMessages = async (id,after) => {
    f.reads.push({roomId:id,after});
    return events[id].filter(e => e.id > after);
  };
  const runner = f.make();
  await runner.cursorStore.set('river372',215);
  await runner.run({signal:f.controller.signal,onPoll:id => {if(id==='river372') f.controller.abort();}});
  assert.deepEqual(f.activations,[subscriptionId]);
  assert.equal(f.submissions.length,2);
  for (const [index, id, marker, history] of [[0,'newroom',217,'newroom history'],[1,'river372',216,'river-only history']]) {
    const sent = f.submissions[index].message;
    const payload = JSON.parse(sent.parts[0].content.value);
    assert.equal(sent.messageId,'dimle-'+subscriptionId+'-'+marker);
    assert.equal(sent.contextId,'dimle-'+subscriptionId+'-'+id);
    assert.equal(payload.roomId,id);
    assert.equal(payload.recentContext.length,1);
    assert.equal(payload.recentContext[0].message,history);
    assert.deepEqual(f.replies[index],{roomId:id,text:'Reply for '+id,clientMessageId:sent.messageId});
    assert.equal(await runner.cursorStore.get(id),marker);
    const task = JSON.parse(await fs.readFile(path.join(f.stateDir,'tasks',sent.messageId+'.json'),'utf8'));
    const delivery = JSON.parse(await fs.readFile(path.join(f.stateDir,'replies',sent.messageId+'.json'),'utf8'));
    assert.equal(task.phase,'done'); assert.equal(delivery.status,'sent');
  }
  assert.deepEqual(f.reads,[{roomId:'newroom',after:0},{roomId:'newroom',after:0},
    {roomId:'river372',after:215},{roomId:'river372',after:0}]);
  await assert.rejects(runner.dispatch({...event(220),roomId:'foreignroom'}),/outside/);
});

test('every round rescans every page and finds a newly inserted earlier-sorting room', async t => {
  const f = await fixture(t);
  const pages = []; let round = 0;
  f.client.getSubscriptionRooms = async (id,{after,limit}) => {
    assert.equal(id,subscriptionId); assert.equal(limit,100);
    pages.push(after);
    if (!after) {
      round++;
      return {rooms:[...(round===2 ? [room('aaroom')] : []),room('river372',999)],nextCursor:'river372'};
    }
    assert.equal(after,'river372');
    return page([room('zetaroom')]);
  };
  f.client.getMessages = async (id,after) => id==='aaroom' ? [event(300)] : [];
  const runner=f.make(); await runner.cursorStore.set('river372',215);
  await runner.run({signal:f.controller.signal,onPoll:id => {if(round===2 && id==='zetaroom') f.controller.abort();}});
  assert.deepEqual(pages,['','river372','','river372']);
  assert.equal(f.activations.length,1);
  assert.equal(f.submissions.length,1);
  assert.equal(f.replies[0].roomId,'aaroom');
  assert.equal(await runner.cursorStore.get('river372'),215);
  assert.equal(await runner.cursorStore.get('aaroom'),300);
});

test('retained river task IDs, reply records and cursor survive switching to global and restarting', async t => {
  const f = await fixture(t);
  const id='dimle-'+subscriptionId+'-216';
  const oldReply='dimle-'+subscriptionId+'-214.json';
  await fs.mkdir(path.join(f.stateDir,'tasks'));
  await fs.mkdir(path.join(f.stateDir,'replies'));
  const retained={phase:'received',message:'Elon retained',attachments:[],
    result:{id:'existing-river-task',status:{state:TaskState.TASK_STATE_WORKING}}};
  await fs.writeFile(path.join(f.stateDir,'tasks',id+'.json'),JSON.stringify(retained));
  await fs.writeFile(path.join(f.stateDir,'replies',oldReply),'{"status":"sent","text":"old reply","result":{"ok":true}}');
  const oldBytes=await fs.readFile(path.join(f.stateDir,'replies',oldReply));
  await fs.writeFile(path.join(f.stateDir,'cursors.json'),'{"river372":215,"unrelated":77}\n');
  f.client.getSubscriptionRooms=async()=>page([room('river372',999)]);
  f.client.getMessages=async (roomId,after)=>{
    f.reads.push({roomId,after});
    assert.equal(roomId,'river372');assert.equal(after,215);
    return [event(216,'Elon retained')];
  };
  let polls=0;
  f.transport.getTask=async ({id})=>{
    assert.equal(id,'existing-river-task');polls++;
    return {id,status:{state:TaskState.TASK_STATE_COMPLETED},artifacts:[{parts:[{text:'retained reply'}]}]};
  };
  const runner=f.make();
  await runner.run({signal:f.controller.signal,onPoll:()=>f.controller.abort()});
  assert.equal(polls,1);assert.equal(f.submissions.length,0);
  assert.deepEqual(f.replies,[{roomId:'river372',text:'retained reply',clientMessageId:id}]);
  assert.deepEqual(await fs.readFile(path.join(f.stateDir,'replies',oldReply)),oldBytes);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(f.stateDir,'cursors.json'),'utf8')),{river372:216,unrelated:77});
  assert.equal(JSON.parse(await fs.readFile(path.join(f.stateDir,'tasks',id+'.json'),'utf8')).phase,'done');
  const restart=f.make(), abort=new AbortController();
  f.client.getMessages=async (_,after)=>{assert.equal(after,216);return [];};
  await restart.run({signal:abort.signal,onPoll:()=>abort.abort()});
  assert.equal(f.activations.length,2); // Once per startup, idempotent server boundary.
  assert.equal(f.replies.length,1);assert.equal(polls,1);
});

test('failed activation retries before discovery without resetting cursor215 or task state', async t => {
  const f=await fixture(t);
  const cursor='{"river372":215}\n';
  await fs.writeFile(path.join(f.stateDir,'cursors.json'),cursor);
  await fs.mkdir(path.join(f.stateDir,'tasks'));
  await fs.writeFile(path.join(f.stateDir,'tasks','retained.json'),'{"phase":"received"}');
  let attempts=0,discovery=0,errors=0;
  f.client.activateSubscription=async id=>{
    assert.equal(id,subscriptionId);
    assert.equal(await fs.readFile(path.join(f.stateDir,'cursors.json'),'utf8'),cursor);
    assert.equal(await fs.readFile(path.join(f.stateDir,'tasks','retained.json'),'utf8'),'{"phase":"received"}');
    assert.equal(discovery,0);
    if(++attempts===1) throw Error('response lost after commit');
    return {created:false};
  };
  f.client.getSubscriptionRooms=async()=>{assert.equal(attempts,2);discovery++;return page([room('river372',999)]);};
  const runner=f.make();
  await runner.run({signal:f.controller.signal,onActivationError:()=>errors++,onPoll:()=>f.controller.abort()});
  assert.equal(attempts,2);assert.equal(errors,1);assert.equal(discovery,1);
  assert.deepEqual(f.reads,[{roomId:'river372',after:215}]);
  assert.equal(await fs.readFile(path.join(f.stateDir,'cursors.json'),'utf8'),cursor);
});

test('abort during failed activation does not start discovery or touch state', async t => {
  const f=await fixture(t);
  f.client.activateSubscription=async()=>{throw Error('offline');};
  f.client.getSubscriptionRooms=async()=>assert.fail('must not discover');
  const runner=f.make();
  await runner.run({signal:f.controller.signal,onActivationError:()=>f.controller.abort()});
  assert.deepEqual(await fs.readdir(f.stateDir),[]);
});

test('excluded rooms are neither read nor initialized, including existing cursor records', async t => {
  const f=await fixture(t);
  f.config.excludeRooms=['room:STORM935','spoon651','otherroom'];
  f.client.getSubscriptionRooms=async()=>page([room('otherroom'),room('river372',215),room('spoon651'),room('storm935')]);
  const runner=f.make();
  await runner.cursorStore.set('storm935',41);await runner.cursorStore.set('spoon651',42);
  const get=runner.cursorStore.get.bind(runner.cursorStore),set=runner.cursorStore.set.bind(runner.cursorStore);
  runner.cursorStore.get=async id=>{assert.equal(id,'river372');return get(id);};
  runner.cursorStore.set=async (id,value)=>{assert.equal(id,'river372');return set(id,value);};
  await runner.run({signal:f.controller.signal,onPoll:()=>f.controller.abort()});
  assert.deepEqual(f.reads,[{roomId:'river372',after:215}]);
  assert.equal(await get('storm935'),41);assert.equal(await get('spoon651'),42);assert.equal(await get('otherroom'),null);
  for(const id of ['storm935','spoon651','otherroom']) await assert.rejects(runner.dispatch({...event(300),roomId:id}),/outside/);
});

test('later page failure causes zero cursor access or room reads and preserves durable state', async t => {
  const f=await fixture(t);
  await fs.writeFile(path.join(f.stateDir,'cursors.json'),'{"river372":215}\n');
  const before=await fs.readFile(path.join(f.stateDir,'cursors.json'));
  let errors=0;const pages=[];
  f.client.getSubscriptionRooms=async (_, {after})=>{
    pages.push(after);
    if(!after) return {rooms:[room('newroom')],nextCursor:'newroom'};
    throw Error('second page unavailable');
  };
  const runner=f.make();
  runner.cursorStore.get=async()=>assert.fail('no cursor access for partial discovery');
  runner.cursorStore.set=async()=>assert.fail('no state mutation for partial discovery');
  await runner.run({signal:f.controller.signal,onPollError:()=>{errors++;f.controller.abort();}});
  assert.equal(errors,1);assert.deepEqual(pages,['','newroom']);assert.deepEqual(f.reads,[]);
  assert.deepEqual(await fs.readFile(path.join(f.stateDir,'cursors.json')),before);
  assert.deepEqual(await fs.readdir(f.stateDir),['cursors.json']);
});

test('malformed later excluded entry rejects the entire batch before any state access', async t => {
  const f=await fixture(t);
  f.client.getSubscriptionRooms=async()=>page([room('newroom'),{roomId:'storm935'}]);
  const runner=f.make();
  runner.cursorStore.get=async()=>assert.fail('no state read');
  runner.cursorStore.set=async()=>assert.fail('no state write');
  let errors=0;
  await runner.run({signal:f.controller.signal,onPollError:()=>{errors++;f.controller.abort();}});
  assert.equal(errors,1);assert.deepEqual(f.reads,[]);assert.deepEqual(await fs.readdir(f.stateDir),[]);
});

test('legacy single-room config keeps bootstrap behavior and never calls activation/discovery', async t => {
  const f=await fixture(t,{discovery:undefined,roomId:'room:RIVER372',legacyApi:true});
  delete f.client.activateSubscription;delete f.client.getSubscriptionRooms;
  let events=[event(215,'Elon historical')];
  f.client.getMessages=async()=>events;
  const runner=f.make();
  await runner.run({signal:f.controller.signal,onPoll:()=>f.controller.abort()});
  assert.equal(await runner.cursorStore.get('river372'),215);assert.equal(f.submissions.length,0);
  events=[...events,event(216)];
  const abort=new AbortController();
  await runner.run({signal:abort.signal,onPoll:()=>abort.abort()});
  assert.equal(f.submissions.length,1);assert.equal(await runner.cursorStore.get('river372'),216);
  assert.equal(f.replies[0].clientMessageId,'dimle-'+subscriptionId+'-216');
});

test('a pending retained task in one room does not block another room adapter', async t => {
  const f=await fixture(t);
  f.client.getSubscriptionRooms=async()=>page([room('aaroom'),room('river372')]);
  f.client.getMessages=async id=>[event(id==='aaroom'?220:221)];
  f.transport.sendMessage=async request=>{
    f.submissions.push(request);
    const id=JSON.parse(request.message.parts[0].content.value).roomId;
    return id==='aaroom'?{id:'working-task',status:{state:TaskState.TASK_STATE_WORKING}}:{parts:[{text:'river reply'}]};
  };
  f.transport.getTask=async()=>({id:'working-task',status:{state:TaskState.TASK_STATE_WORKING}});
  const runner=f.make();let pending=0;
  await runner.run({signal:f.controller.signal,onPollPending:id=>{assert.equal(id,'aaroom');pending++;},
    onPoll:id=>{if(id==='river372')f.controller.abort();}});
  assert.equal(pending,1);assert.equal(f.submissions.length,2);
  assert.deepEqual(f.replies.map(r=>r.roomId),['river372']);
  assert.equal(await runner.cursorStore.get('aaroom'),0);assert.equal(await runner.cursorStore.get('river372'),221);
});

test('global config rejects legacy mode and requires staging exclusions before state/network work', async t => {
  const f=await fixture(t);
  for(const changes of [{legacyApi:true},{excludeRooms:[]},{excludeRooms:['storm935']},
    {excludeRooms:'storm935'},{excludeRooms:[null]},{excludeRooms:['../bad']},{discovery:'globla'}]) {
    assert.throws(()=>validateRunnerConfig({...f.config,...changes}));
  }
  assert.throws(()=>validateRunnerConfig({...f.config,baseUrl:'https://dimle.test',excludeRooms:[]}),/Staging/);
  assert.doesNotThrow(()=>validateRunnerConfig({...f.config,baseUrl:'https://dimle.test',subscriptionId:'other',excludeRooms:[]}));
  assert.deepEqual(await fs.readdir(f.stateDir),[]);
});

for(const [label,pages] of [
  ['missing boundary',[page([{roomId:'newroom'}])]],
  ['negative boundary',[page([room('newroom',-1)])]],
  ['unsafe boundary',[page([room('newroom',Number.MAX_SAFE_INTEGER+1)])]],
  ['invalid room',[page([room('../room')])]],
  ['missing next cursor',[{rooms:[]}]],
  ['duplicate across pages',[{rooms:[room('newroom')],nextCursor:'newroom'},page([room('newroom')])]],
  ['unordered page',[page([room('zetaroom'),room('aaroom')])]],
  ['nonadvancing empty page',[{rooms:[],nextCursor:'newroom'}]],
  ['cursor skips unseen room',[{rooms:[room('newroom')],nextCursor:'zetaroom'}]],
  ['oversized page',[page(Array.from({length:101},(_,i)=>room('room'+String(i).padStart(4,'0'))))]],
]) test('discovery rejects '+label,async()=>{
  let index=0;
  await assert.rejects(discoverSubscriptionRooms({subscriptionId,
    client:{getSubscriptionRooms:async()=>{assert.ok(index<pages.length);return pages[index++];}}}));
});

test('discovery validates exclusions before making a page request',async()=>{
  await assert.rejects(discoverSubscriptionRooms({subscriptionId,excludeRooms:[null],
    client:{getSubscriptionRooms:async()=>assert.fail('no request')}}),/excludeRooms/);
});

test('discovery fails closed above the bounded complete inventory limit',async()=>{
  let offset=0;
  await assert.rejects(discoverSubscriptionRooms({subscriptionId,client:{getSubscriptionRooms:async()=>{
    const rooms=Array.from({length:100},(_,i)=>room('room'+String(offset+i).padStart(4,'0')));
    offset+=100;
    return {rooms,nextCursor:rooms.at(-1).roomId};
  }}}),/exceeds 1000/);
});

test('a failed page round retries from the first page and delivers the new room marker',async t=>{
  const f=await fixture(t);let rounds=0,errors=0;const pages=[];
  f.client.getSubscriptionRooms=async(_, {after})=>{
    pages.push(after);
    if(!after){rounds++;return {rooms:[room('newroom')],nextCursor:'newroom'};}
    if(rounds===1)throw Error('temporary second page failure');
    return page([room('river372',999)]);
  };
  f.client.getMessages=async(id,after)=>{
    assert.equal(rounds,2);
    if(id==='river372'){assert.equal(after,215);return [];}
    return [event(301,'Elon first marker before retry')];
  };
  const runner=f.make();await runner.cursorStore.set('river372',215);
  await runner.run({signal:f.controller.signal,onPollError:()=>errors++,
    onPoll:id=>{if(id==='river372')f.controller.abort();}});
  assert.equal(errors,1);assert.deepEqual(pages,['','newroom','','newroom']);
  assert.equal(f.activations.length,1);assert.equal(f.submissions.length,1);
  assert.equal(f.replies[0].roomId,'newroom');
  assert.equal(await runner.cursorStore.get('newroom'),301);
  assert.equal(await runner.cursorStore.get('river372'),215);
});

test('abort while discovery is in flight leaves no cursor or room read',async t=>{
  const f=await fixture(t);
  f.client.getSubscriptionRooms=async()=>{
    f.controller.abort();return page([room('newroom')]);
  };
  const runner=f.make();
  await runner.run({signal:f.controller.signal});
  assert.deepEqual(f.reads,[]);assert.deepEqual(await fs.readdir(f.stateDir),[]);
});

test('mixed-case IDs survive pagination, adapter context, replies and restart as distinct rooms',async t=>{
  const f=await fixture(t), upper='AbCdEfGhIjKlMn01', lower='abCdEfGhIjKlMn01';
  const pages=[];
  f.client.getSubscriptionRooms=async(_, {after})=>{
    pages.push(after);
    if(after==='')return {rooms:[room(upper,0)],nextCursor:upper};
    assert.equal(after,upper);return page([room(lower,0),room('river372',999)]);
  };
  const rows={[upper]:[event(216,'Elon upper',upper)],[lower]:[event(217,'Elon lower',lower)],river372:[]};
  f.client.getMessages=async(id,after)=>{assert.ok(Object.hasOwn(rows,id));f.reads.push({roomId:id,after});return rows[id].filter(e=>e.id>after);};
  const runner=f.make();await runner.cursorStore.set('river372',215);
  await runner.run({signal:f.controller.signal,onPoll:id=>{if(id==='river372')f.controller.abort();}});
  assert.deepEqual(pages,['',upper]);assert.deepEqual(f.replies.map(r=>r.roomId),[upper,lower]);
  assert.deepEqual(f.submissions.map(r=>r.message.contextId),[upper,lower].map(id=>'dimle-'+subscriptionId+'-'+id));
  assert.deepEqual(f.submissions.map(r=>JSON.parse(r.message.parts[0].content.value).roomId),[upper,lower]);
  const expected={river372:215,[upper]:216,[lower]:217};
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(f.stateDir,'cursors.json'),'utf8')),expected);
  const restart=f.make(),abort=new AbortController();
  await restart.run({signal:abort.signal,onPoll:id=>{if(id==='river372')abort.abort();}});
  assert.equal(f.submissions.length,2);assert.equal(f.replies.length,2);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(f.stateDir,'cursors.json'),'utf8')),expected);
  assert.deepEqual(await discoverSubscriptionRooms({subscriptionId,client:f.client,excludeRooms:[upper]}),[room(lower),room('river372',999)]);
  assert.deepEqual(await discoverSubscriptionRooms({subscriptionId,client:f.client,excludeRooms:[lower]}),[room(upper),room('river372',999)]);
});
