import test from 'node:test';
import assert from 'node:assert/strict';
import { appendAttachmentDraft, validateAttachmentBatch, MAX_ATTACHMENT_BYTES } from './attachment-batch';
import { uploadRoomFiles } from './upload-client';
import { decodeAttachmentMessage } from './attachment-message';

test('draft appends files, removal preserves others, rejected append leaves original unchanged', () => {
  const first = [{size: 1}, {size: 2}];
  const all = appendAttachmentDraft(first, [{size: 3}]);
  assert.deepEqual(all.map(f => f.size), [1,2,3]);
  assert.deepEqual(all.filter((_, i) => i !== 1).map(f => f.size), [1,3]);
  assert.throws(() => appendAttachmentDraft(first, Array(4).fill({size:1})), /5 files/);
  assert.deepEqual(first, [{size:1},{size:2}]);
});
test('batch count and total byte bounds are inclusive and checked before network', async () => {
  validateAttachmentBatch(Array(5).fill({size:0}));
  validateAttachmentBatch([{size:MAX_ATTACHMENT_BYTES}]);
  for (const sizes of [[], Array(6).fill(1), [MAX_ATTACHMENT_BYTES,1], [-1], [NaN]]) {
    await assert.rejects(uploadRoomFiles(sizes.map(size => ({size} as File)), 'room', {
      sync: async () => assert.fail('invalid files must not access session'),
      reconnect: async () => assert.fail('no reconnect'),
    }));
  }
});
test('one batch request carries every file in order and one shared caption/addressee', async () => {
  let calls = 0;
  const files = [new File(['one'], 'one.txt'), new File(['two'], 'two.txt')];
  const result = await uploadRoomFiles(files, 'room', {sync:async ()=>'socket', reconnect:async()=>assert.fail()}, async (url, options) => {
    calls++;
    assert.equal(url, '/api/uploads');
    const form = options!.body as FormData;
    assert.deepEqual(form.getAll('files').map(f => (f as File).name), ['one.txt','two.txt']);
    assert.equal(form.has('file'), false);
    assert.deepEqual(decodeAttachmentMessage((options!.headers as Record<string,string>)['x-dimle-message']), {caption:'Batch',recipient:'Max'});
    return Response.json({message:{id:123,attachments:[]}});
  }, {caption:'Batch',recipient:'Max'});
  assert.equal(calls, 1); assert.equal(result.message.id,123);
});
test('ambiguous batch send is not automatically retried; rejected auth may reconnect once', async () => {
  let calls=0, reconnects=0;
  const files=[new File(['a'],'a'),new File(['b'],'b')];
  const session={sync:async()=>'old',reconnect:async()=>{reconnects++;return 'new';}};
  await assert.rejects(uploadRoomFiles(files,'room',session,async()=>{calls++;throw new TypeError('lost');}),/Network interrupted/);
  assert.equal(calls,1);assert.equal(reconnects,0);
  calls=0;
  await uploadRoomFiles(files,'room',session,async()=>++calls===1?Response.json({}, {status:401}):Response.json({message:{id:1}}));
  assert.equal(calls,2);assert.equal(reconnects,1);
});
