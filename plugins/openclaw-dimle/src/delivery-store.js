import fs from 'node:fs/promises';
import path from 'node:path';
export class DeliveryStore {
  constructor(root) { this.root = root; }
  async send(id, text, send) {
    if (!/^[a-zA-Z0-9_-]{1,180}$/.test(id)) throw new Error('Invalid delivery id');
    await fs.mkdir(this.root, {recursive:true,mode:0o700});
    const file = path.join(this.root,id+'.json');
    let previous;
    try { previous=JSON.parse(await fs.readFile(file,'utf8')); } catch(e) { if(e.code!=='ENOENT') throw e; }
    if(previous) {
      if(previous.text!==text) throw new Error('Delivery payload changed; manual reconciliation required');
      if(previous.status==='sent') return previous.result;
      throw new Error('Uncertain delivery; manual reconciliation required');
    }
    // Exclusive creation is the send fence. Never automatically replay an ambiguous POST.
    const handle=await fs.open(file,'wx',0o600);
    try { await handle.writeFile(JSON.stringify({status:'sending',text})); await handle.sync(); } finally { await handle.close(); }
    const result=await send();
    const tmp=file+'.tmp';
    const completed=await fs.open(tmp,'w',0o600);
    try { await completed.writeFile(JSON.stringify({status:'sent',text,result}));await completed.sync(); } finally {await completed.close();}
    await fs.rename(tmp,file);
    return result;
  }
}
