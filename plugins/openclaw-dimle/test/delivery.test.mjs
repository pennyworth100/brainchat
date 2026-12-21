import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {DeliveryStore} from '../src/delivery-store.js';
import {pollRoomOnce} from '../src/monitor.js';
async function temp(t){const d=await fs.mkdtemp(path.join(os.tmpdir(),'dimle-test-'));t.after(()=>fs.rm(d,{recursive:true,force:true}));return d;}
test('successful delivery survives restart without another POST',async t=>{const d=await temp(t);let posts=0;await new DeliveryStore(d).send('one','hello',async()=>{posts++;return {id:1};});assert.deepEqual(await new DeliveryStore(d).send('one','hello',async()=>{posts++;}),{id:1});assert.equal(posts,1);});
test('lost response never automatically replays POST',async t=>{const d=await temp(t);let posts=0;await assert.rejects(new DeliveryStore(d).send('one','hello',async()=>{posts++;throw Error('timeout');}));await assert.rejects(new DeliveryStore(d).send('one','hello',async()=>{posts++;}),/Uncertain/);assert.equal(posts,1);});
test('concurrent deliveries have one send fence',async t=>{const d=await temp(t);let posts=0;const s=new DeliveryStore(d);const r=await Promise.allSettled([s.send('one','hello',async()=>{posts++;return {id:1};}),s.send('one','hello',async()=>{posts++;return {id:1};})]);assert.equal(posts,1);assert.ok(r.some(x=>x.status==='fulfilled'));});
test('payload replacement refused',async t=>{const d=await temp(t);const s=new DeliveryStore(d);await s.send('one','hello',async()=>({id:1}));await assert.rejects(s.send('one','changed',async()=>{}),/payload changed/);});
test('room mention filtering keeps context but skips self and commands',async()=>{let c=1;const calls=[];const events=[{id:1,username:'Max',message:'context'},{id:2,username:'Elon',message:'no mention'},{id:3,username:'Alfred (AI)',message:'Alfred self'},{id:4,username:'Max',message:'/Alfred command'},{id:5,username:'Max',message:'Alfredzie, co myślisz?'}];await pollRoomOnce({roomId:'storm935',ownUsername:'Alfred',ownAliases:['Alfred (AI)'],mentionPattern:'\\bAlfred(?:zie)?\\b',legacyApi:true,client:{getMessages:async()=>events},cursorStore:{get:async()=>c,set:async(_,v)=>{c=v;}},dispatch:async e=>calls.push(e)});assert.deepEqual(calls.map(x=>x.id),[5]);assert.equal(calls[0].recentContext.length,4);assert.equal(c,5);});
test('history gap blocks before dispatch or cursor advancement',async()=>{let c=1;await assert.rejects(pollRoomOnce({roomId:'storm935',ownUsername:'Alfred',legacyApi:true,client:{getMessages:async()=>[{id:500,username:'Max',message:'Alfred'}]},cursorStore:{get:async()=>c,set:async(_,v)=>{c=v;}},dispatch:async()=>assert.fail()}),/History gap/);assert.equal(c,1);});
