import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {RoomA2AAdapter} from '../adapter.mjs';
import {attachmentMetadata} from '../../../plugins/openclaw-dimle/src/message-context.js';
const event={id:15,roomId:'testroom',username:'Max',message:'Alfred, a poprzedni obrazek?'};
async function fixture(t,extra={}){
 const stateDir=await fs.mkdtemp(path.join(os.tmpdir(),'dimle-media-'));
 t.after(()=>fs.rm(stateDir,{recursive:true,force:true}));
 const requests=[];let replies=0;
 const adapter=new RoomA2AAdapter({roomId:'testroom',subscriptionId:'test',stateDir,
  transport:{sendMessage:async request=>{requests.push(request);return {parts:[{text:'OK'}]};}},
  sendReply:async()=>{replies++;},...extra});
 return {adapter,requests,stateDir,replies:()=>replies};
}
test('fresh history retains earlier attachment after its cursor was committed; filters room and future events',async t=>{
 const f=await fixture(t,{getContext:async()=>[
 {id:12,type:'file',name:'photo.jpg',mime:'image/jpeg',size:50,url:'/uploads/token/photo.jpg',username:'Max'},
 {id:13,roomId:'foreign',message:'private'},
 {id:16,message:'future'}]});
 await f.adapter.dispatch(event);
 const payload=JSON.parse(f.requests[0].message.parts[0].content.value);
 assert.equal(payload.recentContext.length,1);
 assert.deepEqual(payload.recentContext[0].attachments,[{type:'file',name:'photo.jpg',mime:'image/jpeg',size:50,path:'/uploads/token/photo.jpg'}]);
 assert.equal(payload.bridgeCapabilities.attachmentContent,false);
 assert.equal(payload.bridgeCapabilities.attachmentMetadata,true);
 await f.adapter.dispatch(event);
 assert.equal(f.requests.length,1);assert.equal(f.replies(),1);
});
test('history failure precedes submission fence and permits retry',async t=>{
 let reads=0;const f=await fixture(t,{getContext:async()=>{if(++reads===1)throw Error('history unavailable');return [];}});
 await assert.rejects(f.adapter.dispatch(event),/history unavailable/);
 assert.equal(f.requests.length,0);assert.deepEqual(await fs.readdir(f.stateDir),[]);
 await f.adapter.dispatch(event);assert.equal(f.requests.length,1);
});
test('attachment-only event is represented and cannot be replaced on retry',async t=>{
 const f=await fixture(t);
 const file={...event,message:'[image]',type:'image',url:'/uploads/token/p.png',name:'p.png',mime:'image/png'};
 await f.adapter.dispatch(file);
 assert.equal(JSON.parse(f.requests[0].message.parts[0].content.value).attachments[0].path,'/uploads/token/p.png');
 await assert.rejects(f.adapter.dispatch({...file,url:'/uploads/token/q.png'}),/Event changed/);
 assert.equal(f.requests.length,1);assert.equal(f.replies(),1);
});
test('attachment metadata never forwards external or traversal URLs',()=>{
 for(const url of ['https://foreign.invalid/a','//foreign.invalid/a','/uploads/token/../secret','/uploads/token/%2e%2e','/uploads/token/a?key=secret'])
  assert.equal(attachmentMetadata({type:'file',url})[0].path,undefined);
 assert.deepEqual(attachmentMetadata({type:'message',url:'/uploads/token/p.png'}),[]);
});
