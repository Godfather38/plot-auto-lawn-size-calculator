import {createHash} from 'node:crypto';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
const manifest=JSON.parse(await readFile(new URL('assets.json',import.meta.url),'utf8'));
const verified=new Set(['astra/n5/runtime/model.onnx','astra/n5/runtime/ort/ort-wasm-simd-threaded.wasm']);
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
for(const {path,sha256} of manifest){
  if(!verified.delete(path)||!/^[a-f0-9]{64}$/.test(sha256))throw Error('Invalid preview asset manifest.');
  const dest=new URL('public/'+path,import.meta.url);
  const existing=await readFile(dest).catch(e=>{if(e.code!=='ENOENT')throw e;return null;});
  if(existing&&sha(existing)===sha256)continue;
  const source=new URL(path,'https://mowprint.pages.dev/');
  const response=await fetch(source,{signal:AbortSignal.timeout(30000),redirect:'error'});
  if(!response.ok)throw Error(path+': request returned '+response.status);
  const bytes=Buffer.from(await response.arrayBuffer());
  if(sha(bytes)!==sha256)throw Error(path+': public asset changed; the preview expects the tested version.');
  await mkdir(new URL('./',dest),{recursive:true});
  await writeFile(dest,bytes);
  console.log('Verified '+path+' ('+bytes.length+' bytes)');
}
if(verified.size)throw Error('The preview asset manifest is incomplete.');