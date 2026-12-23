import test from 'node:test';
import assert from 'node:assert/strict';
import {pollRoomOnce} from '../src/monitor.js';
test('addressed question retains preceding attachment metadata without dispatching unaddressed file',async()=>{
 let cursor=10;const events=[];
 await pollRoomOnce({roomId:'testroom',ownUsername:'Alfred',mentionPattern:'Alfred',
 client:{getMessages:async()=>[
 {id:11,username:'Max',type:'file',name:'photo.webp',mime:'image/webp',url:'/uploads/token/photo.webp'},
 {id:12,username:'Max',message:'Alfred, co jest na obrazku?'}]},
 cursorStore:{get:async()=>cursor,set:async(_,v)=>{cursor=v;}},dispatch:async e=>events.push(e)});
 assert.equal(events.length,1);assert.equal(cursor,12);
 assert.equal(events[0].recentContext[0].attachments[0].mime,'image/webp');
 assert.equal(events[0].recentContext[0].attachments[0].path,'/uploads/token/photo.webp');
});
