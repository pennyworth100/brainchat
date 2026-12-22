import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import multer from 'multer';
import express from 'express';
import { createBatchUploadParser } from './upload-parser';

for (const variant of ['five','six','field','oversize','wrong','truncated']) {
 test(`batch parser ${variant}: bounded disk writes and cleanup`, {timeout:5000}, async t => {
  const root=await mkdtemp(path.join(tmpdir(),'dimle-batch-'));
  const app=express();
  const parser=createBatchUploadParser(multer.diskStorage({destination:root}),6);
  let saved=0;
  app.post('/',(req,res)=>parser(req,res,error=>{
    if(error)return res.status(400).json({error:error.message});
    saved++;res.json({count:(req.files as Express.Multer.File[]).length});
  }));
  const server=app.listen(0,'127.0.0.1');
  await new Promise<void>(r=>server.once('listening',r));
  t.after(async()=>{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));await rm(root,{recursive:true,force:true});});
  const url=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
  const boundary='batch-test';
  const part=(name='files',body='abc')=>`--${boundary}\r\nContent-Disposition: form-data; name="${name}"; filename="same.txt"\r\nContent-Type: text/plain\r\n\r\n${body}\r\n`;
  let body=part().repeat(variant==='six'?6:variant==='five'?5:1);
  if(variant==='field')body+=`--${boundary}\r\nContent-Disposition: form-data; name="x[999999999]"\r\n\r\nx\r\n`;
  if(variant==='oversize')body+=part('files','1234567');
  if(variant==='wrong')body+=part('file');
  if(variant!=='truncated')body+=`--${boundary}--\r\n`;
  const response=await fetch(url,{method:'POST',headers:{'content-type':`multipart/form-data; boundary=${boundary}`},body,signal:AbortSignal.timeout(3000)});
  assert.equal(response.status,variant==='five'?200:400);
  await response.arrayBuffer();
  assert.equal(saved,variant==='five'?1:0);
  assert.equal((await readdir(root)).length,variant==='five'?5:0);
 });
}
