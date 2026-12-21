import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveDimleAccount,dimlePlugin} from '../src/channel.js';
test('empty account is safely inspectable before channel setup',async()=>{
 const a=resolveDimleAccount({});assert.equal(a.enabled,false);assert.equal(a.configured,false);assert.deepEqual(a.rooms,[]);
 assert.equal((await dimlePlugin.status.probeAccount({account:a})).ok,false);
});
test('only complete resolved account is configured and explicit opt-in enables it',()=>{
 const v={baseUrl:'https://www.dimle.com',apiKey:'x'.repeat(32),username:'Alfred',rooms:['storm935'],agentId:'dimle',stateDir:'/tmp/dimle'};
 assert.equal(resolveDimleAccount({channels:{dimle:v}}).enabled,false);
 assert.equal(resolveDimleAccount({channels:{dimle:{...v,enabled:true}}}).configured,true);
 assert.equal(resolveDimleAccount({channels:{dimle:{...v,apiKey:{source:'exec',provider:'keychain',id:'dimle'}}}}).configured,false);
 assert.equal(resolveDimleAccount({channels:{dimle:{...v,stateDir:'relative'}}}).configured,false);
});
