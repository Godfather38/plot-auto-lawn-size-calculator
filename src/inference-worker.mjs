import {parentPort} from 'node:worker_threads';
import {infer,load} from './kernel.mjs';
try {
  await load();
  parentPort.postMessage({ready:true});
} catch (err) {
  parentPort.postMessage({startupError:err.message});
  parentPort.close();
}
parentPort.on('message',async ({id,data})=>{
  try {
    const previewImage = Buffer.from(data.rgb).toString('base64');
    const value = await infer(data);
    parentPort.postMessage({id,value:{...value,previewImage}});
  } catch {parentPort.postMessage({id,error:'Could not decode or process USDA imagery.'});}
});
