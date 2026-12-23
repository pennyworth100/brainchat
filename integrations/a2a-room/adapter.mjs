import {DeliveryPendingError} from '../../plugins/openclaw-dimle/src/delivery-pending.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { JsonRpcTransportFactory } from '@a2a-js/sdk/client';
import { Role, TaskState } from '@a2a-js/sdk';
import {attachmentMetadata,contextMessage} from '../../plugins/openclaw-dimle/src/message-context.js';
export async function createTransport({endpoint,token,fetchImpl=fetch}) {
 const url=new URL(endpoint);
 if(url.username||url.password||url.hash||url.search||!(url.protocol==='https:'||(url.protocol==='http:'&&['127.0.0.1','[::1]'].includes(url.hostname)))) throw Error('A2A requires HTTPS or explicit loopback');
 if(typeof token!=='string'||token.length<16) throw Error('A2A credential required');
 const pinnedFetch=async(input,init={})=>{
  if(new URL(typeof input==='string'?input:input.url||input.href).href!==url.href) throw Error('A2A destination changed');
  return fetchImpl(input,{...init,redirect:'error',signal:AbortSignal.timeout(20000),headers:{...Object.fromEntries(new Headers(init.headers)),Authorization:'Bearer '+token}});
 };
 return new JsonRpcTransportFactory({fetchImpl:pinnedFetch}).create(url.href,{capabilities:{streaming:false,pushNotifications:false}});
}
async function save(file,value){const h=await fs.open(file+'.tmp','w',0o600);try{await h.writeFile(JSON.stringify(value));await h.sync();}finally{await h.close();}await fs.rename(file+'.tmp',file);}
export class RoomA2AAdapter {
 constructor({roomId,subscriptionId,transport,stateDir,sendReply,getContext}) {
  if(!/^[A-Za-z0-9_-]{4,64}$/.test(roomId)||!/^[a-z0-9_-]{1,64}$/.test(subscriptionId))throw Error('Invalid subscription');
  Object.assign(this,{roomId,subscriptionId,transport,stateDir,sendReply,getContext}); this.active=false;
 }
 async dispatch(event) {
  if(this.active)throw Error('Subscription already dispatching');
  this.active=true;try{return await this.process(event);}finally{this.active=false;}
 }
 async process(event) {
  if(event.roomId!==this.roomId||!Number.isSafeInteger(event.id)||event.id<1||typeof event.message!=='string'||event.message.length>10000) throw Error('Invalid room event');
  const id='dimle-'+this.subscriptionId+'-'+event.id;
  await fs.mkdir(this.stateDir,{recursive:true,mode:0o700});const file=path.join(this.stateDir,id+'.json');
  let state;try{state=JSON.parse(await fs.readFile(file,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
  if(state&&(state.message!==event.message||JSON.stringify(state.attachments||[])!==JSON.stringify(attachmentMetadata(event))))throw Error('Event changed');
  if(state?.phase==='done')return;
  if(state?.phase==='dispatching')throw Error('A2A submission outcome unknown; reconcile before retry');
  if(!state){
   // Fetch bounded same-room history before fencing the network submission.
   // A failed history read must remain safely retryable.
   const history=this.getContext ? (await this.getContext(event.id))
     .filter(e=>Number.isSafeInteger(e.id)&&e.id<event.id&&(!e.roomId||e.roomId===this.roomId))
     .sort((a,b)=>a.id-b.id).slice(-20).map(contextMessage) : (event.recentContext||[]).slice(-20);
   const payload={roomId:event.roomId,sender:event.username,message:event.message,
    attachments:attachmentMetadata(event),recentContext:history,
    bridgeCapabilities:{attachmentContent:false,attachmentMetadata:true,
     note:'Attachment entries confirm files were posted. Only metadata is supplied; image pixels and file contents are NOT available. Do not claim an attachment is absent or its contents have been inspected.'}};
   state={phase:'dispatching',message:event.message,attachments:attachmentMetadata(event)};
   // Exclusive fence survives process restart. Ambiguous submissions are never resent.
   const h=await fs.open(file,'wx',0o600);try{await h.writeFile(JSON.stringify(state));await h.sync();}finally{await h.close();}
   const result=await this.transport.sendMessage({message:{messageId:id,contextId:'dimle-'+this.subscriptionId+'-'+this.roomId,role:Role.ROLE_USER,parts:[{content:{$case:'text',value:JSON.stringify(payload)}}]},configuration:{returnImmediately:true}});
   state={...state,phase:'received',result};await save(file,state);
  }
  let result=state.result;
  if(result.status){
   if(!result.id)throw Error('A2A task missing ID');
   if([TaskState.TASK_STATE_SUBMITTED,TaskState.TASK_STATE_WORKING].includes(result.status.state)){
    result=await this.transport.getTask({id:result.id});state={...state,result};await save(file,state);
   }
   if([TaskState.TASK_STATE_SUBMITTED,TaskState.TASK_STATE_WORKING].includes(result.status.state))throw new DeliveryPendingError();
   if(![TaskState.TASK_STATE_COMPLETED,TaskState.TASK_STATE_INPUT_REQUIRED].includes(result.status.state))throw Error('A2A task did not complete successfully');
  }
  const parts=result.status?(result.artifacts||[]).flatMap(a=>a.parts||[]).concat(result.status.state===TaskState.TASK_STATE_INPUT_REQUIRED?(result.status.message?.parts||[]):[]):result.parts||[];
  const text=parts.map(p=>p.content?.$case==='text'?p.content.value:p.text).filter(t=>typeof t==='string').join('\n').trim();
  if(text.length>10000)throw Error('A2A reply exceeds room limit');
  if(text&&text!=='NO_REPLY')await this.sendReply(id,text);
  await save(file,{...state,phase:'done'});
 }
}
