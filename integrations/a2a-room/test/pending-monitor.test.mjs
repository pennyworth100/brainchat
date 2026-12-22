import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {TaskState} from '@a2a-js/sdk';
import {RoomA2AAdapter} from '../adapter.mjs';
import {runDimleMonitor} from '../../../plugins/openclaw-dimle/src/monitor.js';
import {DeliveryPendingError} from '../../../plugins/openclaw-dimle/src/delivery-pending.js';

test('pending task retains cursor, logs once, then completes without resubmission', async t => {
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pending-monitor-'));
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 let cursor=10,sends=0,polls=0,replies=0,pending=0; const info=[],warn=[];
 const abort=new AbortController();
 const working={id:'task',status:{state:TaskState.TASK_STATE_WORKING}};
 const adapter=new RoomA2AAdapter({roomId:'testroom',subscriptionId:'fixture',stateDir:dir,
 transport:{sendMessage:async()=>{sends++;return working;},getTask:async()=>{
 polls++;return polls<3?working:{id:'task',status:{state:TaskState.TASK_STATE_COMPLETED},artifacts:[{parts:[{text:'OK'}]}]};}},
 sendReply:async()=>{replies++;}});
 await runDimleMonitor({rooms:['testroom'],signal:abort.signal,pollMs:500,ownUsername:'Elon',
 client:{getMessages:async()=>[{id:11,username:'Fixture',message:'Elon test'}]},
 cursorStore:{get:async()=>cursor,set:async(_,v)=>{cursor=v;}},
 dispatch:e=>adapter.dispatch(e),log:{info:s=>info.push(s),warn:s=>warn.push(s)},
 onPollPending:()=>{pending++;assert.equal(cursor,10);},onPoll:()=>abort.abort()});
 assert.equal(pending,2);assert.equal(cursor,11);assert.equal(sends,1);assert.equal(polls,3);
 assert.equal(replies,1);assert.equal(info.length,1);assert.equal(warn.length,0);
});

test('pending room does not hide another room failure', async()=>{
 const abort=new AbortController();const warnings=[];let pending=0,failures=0;
 await runDimleMonitor({rooms:['pendingroom','failedroom'],signal:abort.signal,pollMs:500,ownUsername:'Elon',
 client:{getMessages:async()=>[{id:1,username:'Fixture',message:'test'}]},
 cursorStore:{get:async()=>0,set:async()=>assert.fail('must retain cursors')},
 dispatch:async e=>{if(e.roomId==='pendingroom')throw new DeliveryPendingError();throw Error('network unavailable');},
 log:{warn:s=>warnings.push(s)},onPollPending:()=>pending++,
 onPollError:()=>{failures++;abort.abort();}});
 assert.equal(pending,1);assert.equal(failures,1);assert.equal(warnings.length,1);
 assert.match(warnings[0],/failedroom/);
});

test('plain error with pending wording remains a failure',async()=>{
 const abort=new AbortController();let failures=0,pending=0;
 await runDimleMonitor({rooms:['testroom'],signal:abort.signal,ownUsername:'Elon',
 client:{getMessages:async()=>[{id:1,username:'Fixture',message:'test'}]},
 cursorStore:{get:async()=>0,set:async()=>assert.fail()},
 dispatch:async()=>{throw Error('A2A task pending');},onPollPending:()=>pending++,
 onPollError:()=>{failures++;abort.abort();}});
 assert.equal(failures,1);assert.equal(pending,0);
});
