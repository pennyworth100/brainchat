import test from 'node:test';
import assert from 'node:assert/strict';
import { attachmentMetadata, contextMessage } from '../src/message-context.js';
test('batch attachment metadata preserves each file and shared caption without fetching content', () => {
 const event={id:7,type:'file',username:'Max',message:'Both files',attachments:[
  {name:'a.txt',url:'/uploads/token/a.txt',size:1,mime:'text/plain'},
  {name:'b.png',url:'https://foreign.invalid/file',size:2,mime:'image/png'}]};
 const items=attachmentMetadata(event);
 assert.equal(items.length,2);assert.equal(items[0].path,'/uploads/token/a.txt');
 assert.equal(items[1].path,undefined);assert.equal(items[1].name,'b.png');
 assert.deepEqual(contextMessage(event).attachments,items);
 assert.equal(contextMessage(event).message,'Both files');
 assert.equal(attachmentMetadata({...event,attachments:Array(6).fill(event.attachments[0])}).length,5);
});
