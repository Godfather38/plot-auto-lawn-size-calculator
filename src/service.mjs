import {Worker} from 'node:worker_threads';
import {prepare, PlotError} from './kernel.mjs';

export function setting(name,fallback,min,max) {
  const n=process.env[name]===undefined?fallback:Number(process.env[name]);
  if (!Number.isInteger(n)||n<min||n>max) throw Error(name+' is outside its supported range.');
  return n;
}
const late=()=>new PlotError(504,'Measurement timed out. Please try again.');
const unavailable=()=>new PlotError(503,'The model is starting or restarting. Please try again.',3);

function pool(width) {
  let running=0;
  const waiting=[];
  function pump() {
    while(running<width&&waiting.length) {
      const j=waiting.shift();
      j.signal.removeEventListener('abort',j.remove);
      if(j.signal.aborted){j.reject(late());continue;}
      running++;
      Promise.resolve().then(j.run).then(j.resolve,j.reject).finally(()=>{running--;pump();});
    }
  }
  return (run,signal)=>new Promise((resolve,reject)=>{
    if(signal.aborted){reject(late());return;}
    const j={run,signal,resolve,reject,remove:()=>{
      const i=waiting.indexOf(j);
      if(i>=0)waiting.splice(i,1);
      reject(late());
    }};
    signal.addEventListener('abort',j.remove,{once:true});waiting.push(j);pump();
  });
}
export function createService({
  max=setting('PLOT_MAX_REQUESTS',16,1,32),
  imageryJobs=setting('PLOT_IMAGERY_JOBS',3,1,4),
  deadlineMs=setting('PLOT_REQUEST_MS',55000,1000,90000),
  fetchImagery=prepare,
  modelWorker=()=>new Worker(new URL('./inference-worker.mjs',import.meta.url)),
}={}) {
  let admitted=0,worker=null,ready=null,jobId=0,current=null;
  const download=pool(imageryJobs),model=pool(1);
  function load() {
    if(ready)return ready;
    const w=modelWorker();
    worker=w;
    ready=new Promise((resolve,reject)=>{
      const fatal=(startup)=> {
        if(worker!==w)return;
        worker=null;ready=null;
        current?.reject(unavailable());current=null;
        reject(startup instanceof Error?startup:unavailable());
      };
      w.on('error',fatal);
      w.on('exit',()=>fatal());
      w.on('message',m=>{
        if(m.ready){resolve();return;}
        if(m.startupError){fatal(Error(m.startupError));return;}
        if(!current || m.id!==current.id)return;
        const j=current;current=null;
        if(m.error)j.reject(new PlotError(502,m.error));else j.resolve(m.value);
      });
    });
    return ready;
  }
  async function close() {
    const pending=worker;
    if(pending)await pending.terminate();
  }
  async function runModel(data,signal){
    await load();
    if(signal.aborted)throw late();
    return new Promise((resolve,reject)=>{
      const w=worker;
      let watchdog;
      function cleanup(){clearTimeout(watchdog);}
      current={id:++jobId,resolve:(m)=>{cleanup();resolve(m);},reject:(e)=>{cleanup();reject(e);}};
      // An auditable hard ceiling: disconnects expire the request, but we let a normally
      // finishing inference finish instead of restarting the worker for every closed tab.
      watchdog=setTimeout(()=>{void w.terminate();},30000);
      try{w.postMessage({id:jobId,data},[data.rgb,data.ir]);}
      catch{current=null;cleanup();reject(unavailable());}
    });
  }
  async function measure(input,clientSignal) {
    if(admitted>=max)throw new PlotError(503,'This server is busy. Try again shortly.',3);
    admitted++;
    const started=performance.now(),deadline=Date.now()+deadlineMs,clock=new AbortController();
    const signal=clientSignal?AbortSignal.any([clientSignal,clock.signal]):clock.signal;
    const timer=setTimeout(()=>clock.abort(),deadlineMs);
    let abort;
    const ended=new Promise((_,reject)=>{
      abort=()=>reject(late());
      if(signal.aborted)abort();else signal.addEventListener('abort',abort,{once:true});
    });
    const work=(async()=>{
      const asset=await download(()=>fetchImagery(input,deadline,signal),signal);
      const out=await model(()=>runModel(asset,signal),signal);
      out.ms.queue=Math.max(0,Math.round(performance.now()-started-out.ms.picture-out.ms.model));
      return out;
    })().finally(()=>{admitted--;});
    try{return await Promise.race([work,ended]);}
    catch(error){if(signal.aborted)throw late();throw error;}
    finally{clearTimeout(timer);signal.removeEventListener('abort',abort);}
  }
  return {load,close,measure};
}
