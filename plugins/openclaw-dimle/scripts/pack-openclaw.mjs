import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {build} from 'esbuild';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const out=path.resolve(process.argv[2]||'dimle.tgz');
try{await fs.access(out);throw Error('Output already exists: '+out);}catch(e){if(e.code!=='ENOENT')throw e;}
const tmp=await fs.mkdtemp(path.join(root,'node_modules','.dimle-pack-'));
try{
 const base=path.join(tmp,'base.tgz');
 const receipt=JSON.parse(execFileSync('openclaw',['plugins','pack','--root',root,'--out',base,'--json'],{encoding:'utf8'}));
 if(createHash('sha256').update(await fs.readFile(base)).digest('hex')!==receipt.sha256)throw Error('Base artifact hash mismatch');
 execFileSync('/usr/bin/tar',['-xzf',base,'-C',tmp]);
 // Host pack 2026.12.16 bundles index/setup but omits its own named secret-contract API.
 await build({absWorkingDir:root,entryPoints:['secret-contract-api.js'],outfile:path.join(tmp,'package','dist','secret-contract-api.js'),bundle:true,format:'esm',platform:'node',target:'node24',external:['openclaw','openclaw/*']});
 const contract=await import(path.join(tmp,'package','dist','secret-contract-api.js'));
 if(!contract.secretTargetRegistryEntries?.length||typeof contract.collectRuntimeConfigAssignments!=='function')throw Error('Packed SecretRef contract missing');
 await import(path.join(tmp,'package','dist','index.js'));
 await fs.mkdir(path.dirname(out),{recursive:true});
 execFileSync('/usr/bin/tar',['-czf',out,'-C',tmp,'package']);
 const bytes=await fs.readFile(out);
 console.log(JSON.stringify({path:out,sha256:createHash('sha256').update(bytes).digest('hex'),bytes:bytes.length,pluginId:'dimle',baseArtifactSha256:receipt.sha256,supplement:'dist/secret-contract-api.js; bundled from source; no runtime dependencies',entryImport:'PASS',secretContract:'PASS'},null,2));
}finally{await fs.rm(tmp,{recursive:true,force:true});}
