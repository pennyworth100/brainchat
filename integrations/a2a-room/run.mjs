import fs from 'node:fs/promises';
import {createTransport} from './adapter.mjs';
import {createDimleClient} from '../../plugins/openclaw-dimle/src/client.js';
import {createSubscriptionRunner,validateRunnerConfig} from './runner.mjs';

const config=JSON.parse(await fs.readFile(process.argv[2],'utf8'));
validateRunnerConfig(config);
if(!process.env.DIMLE_API_KEY||!process.env.A2A_PEER_TOKEN)throw Error('Missing injected credentials');
const client=createDimleClient({baseUrl:config.baseUrl,apiKey:process.env.DIMLE_API_KEY,username:config.username,legacyApi:config.legacyApi===true});
const transport=await createTransport({endpoint:config.endpoint,token:process.env.A2A_PEER_TOKEN});
const runner=createSubscriptionRunner({config,client,transport});
const abort=new AbortController();
process.once('SIGTERM',()=>abort.abort());process.once('SIGINT',()=>abort.abort());
await runner.run({signal:abort.signal,log:{
  info:message=>console.info(message),
  warn:()=>console.error('Subscription activation/discovery/delivery unavailable; retaining state and retrying')
}});
