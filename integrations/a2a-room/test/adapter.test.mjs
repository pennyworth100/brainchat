import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {TaskState} from '@a2a-js/sdk';
import {createTransport,RoomA2AAdapter} from '../adapter.mjs';
const event={id:10,roomId:'storm935',username:'Dimle Test',message:'Alfred test',recentContext:[]};
async function temp(t){const d=await fs.mkdtemp(path.join(os.tmpdir(),'dimle-a2a-'));t.after(()=>fs.rm(d,{recursive:true,force:true}));return d;}
const done={id:'task-10',status:{state:TaskState.TASK_STATE_COMPLETED},artifacts:[{parts:[{text:'OK'}]}]};
test('official SDK exchanges authenticated A2A 1.0 JSON-RPC over HTTP',async t=>{
 let request;
 const server=http.createServer(async(req,res)=>{const chunks=[];for await(const c of req)chunks.push(c);request={auth:req.headers.authorization,body:JSON.parse(Buffer.concat(chunks))};res.setHeader('Content-Type','application/json');res.end(JSON.stringify({jsonrpc:'2.0',id:request.body.id,result:{task:{id:'task-10',contextId:'ctx',status:{state:'TASK_STATE_COMPLETED'},artifacts:[{artifactId:'reply',parts:[{text:'OK'}]}]}}}));});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const transport=await createTransport({endpoint:'http://127.0.0.1:'+server.address().port+'/a2a/v1',token:'fixture-token-123456789'});
 const sent=[];await new RoomA2AAdapter({roomId:'storm935',subscriptionId:'alfred',transport,stateDir:await temp(t),sendReply:async(id,text)=>sent.push({id,text})}).dispatch(event);
 assert.equal(request.auth,'Bearer fixture-token-123456789');assert.equal(request.body.method,'SendMessage');
 assert.equal(request.body.params.message.messageId,'dimle-alfred-10');assert.equal(request.body.params.message.role,'ROLE_USER');assert.equal(sent[0].text,'OK');
});
test('restart polls retained task instead of repeating SendMessage',async t=>{
 const stateDir=await temp(t);let submissions=0,polls=0,replies=0;
 const transport={sendMessage:async()=>{submissions++;return {id:'task-10',status:{state:TaskState.TASK_STATE_WORKING}};},getTask:async()=>{polls++;return polls===1?{id:'task-10',status:{state:TaskState.TASK_STATE_WORKING}}:done;}};
 const opts={roomId:'storm935',subscriptionId:'alfred',transport,stateDir,sendReply:async()=>{replies++;}};
 await assert.rejects(new RoomA2AAdapter(opts).dispatch(event),/pending/);
 await new RoomA2AAdapter(opts).dispatch(event);await new RoomA2AAdapter(opts).dispatch(event);
 assert.equal(submissions,1);assert.equal(replies,1);
});
test('unknown submission outcome is retained and not resubmitted',async t=>{
 const stateDir=await temp(t);let attempts=0;const opts={roomId:'storm935',subscriptionId:'alfred',stateDir,transport:{sendMessage:async()=>{attempts++;throw Error('timeout');}},sendReply:async()=>assert.fail()};
 await assert.rejects(new RoomA2AAdapter(opts).dispatch(event),/timeout/);
 await assert.rejects(new RoomA2AAdapter(opts).dispatch(event),/outcome unknown/);assert.equal(attempts,1);
});
test('foreign room refused before network',async t=>{const a=new RoomA2AAdapter({roomId:'storm935',subscriptionId:'alfred',stateDir:await temp(t),transport:{sendMessage:async()=>assert.fail()}});await assert.rejects(a.dispatch({...event,roomId:'other123'}),/Invalid room/);});
test('remote plaintext endpoint refused',async()=>{await assert.rejects(createTransport({endpoint:'http://example.com/a2a',token:'fixture-token-123456789'}),/HTTPS/);});
test('failed task never becomes a room reply',async t=>{const a=new RoomA2AAdapter({roomId:'storm935',subscriptionId:'alfred',stateDir:await temp(t),transport:{sendMessage:async()=>({id:'failed',status:{state:TaskState.TASK_STATE_FAILED}})},sendReply:async()=>assert.fail()});await assert.rejects(a.dispatch(event),/did not complete/);});
test('no token follows a redirect',async()=>{
 let opts;const transport=await createTransport({endpoint:'https://example.com/a2a',token:'fixture-token-123456789',fetchImpl:async(_,o)=>{opts=o;throw Error('redirect refused');}});
 await assert.rejects(transport.sendMessage({message:{messageId:'m',role:1,parts:[{text:'x'}]}}));assert.equal(opts.redirect,'error');
});
