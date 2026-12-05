import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {createService,setting} from './src/service.mjs';
import {rect} from './src/geometry.mjs';

const limit=64*1024;
const staticFiles=new Map([
  ['/',['index.html','text/html; charset=utf-8']],
  ['/app.js',['app.js','text/javascript; charset=utf-8']],
  ['/style.css',['style.css','text/css; charset=utf-8']],
]);
const common={
  'x-content-type-options':'nosniff','referrer-policy':'no-referrer',
  'content-security-policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data: blob:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
};
export function buildServer(service) {
  const server=http.createServer({requestTimeout:10000,headersTimeout:6000,maxHeaderSize:8192},async(req,res)=>{
    const path=(req.url||'').split('?')[0];
    const reply=(status,data,extra={})=>{
      if(res.writableEnded||res.destroyed)return;
      res.writeHead(status,{...common,'content-type':'application/json; charset=utf-8','cache-control':'no-store',...extra});
      res.end(JSON.stringify(data));
    };
    if(path==='/healthz'&&req.method==='GET')return reply(200,{ok:true});
    if(staticFiles.has(path) && ['GET','HEAD'].includes(req.method)){
      try {
        const [file,type]=staticFiles.get(path);
        const content=await readFile(new URL('./public/'+file,import.meta.url));
        res.writeHead(200,{...common,'content-type':type,'content-length':content.length,'cache-control':'no-cache'});
        return res.end(req.method==='HEAD'?undefined:content);
      }catch{return reply(500,{error:'The app files are missing.'});}
    }
    if(path!=='/api/measure')return reply(404,{error:'Not found.'});
    if(req.method!=='POST')return reply(405,{error:'Use POST.'},{allow:'POST'});
    const origin=req.headers.origin;
    let same=true;
    try{if(origin)same=process.env.PUBLIC_ORIGIN?origin===process.env.PUBLIC_ORIGIN:new URL(origin).host===req.headers.host;}
    catch{same=false;}
    if(!same||['cross-site','same-site'].includes(req.headers['sec-fetch-site'])){
      req.resume();return reply(403,{error:'Open the calculator directly to run a measurement.'});
    }
    if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||'')){
      req.resume();return reply(415,{error:'Send JSON.'});
    }
    if(Number(req.headers['content-length'])>limit){req.resume();return reply(413,{error:'The request is too large.'});}
    const stop=new AbortController();
    const closed=()=>stop.abort();
    res.once('close',closed);
    try {
      const chunks=[];let bytes=0;
      for await(const c of req.iterator({destroyOnReturn:false})){
        if((bytes+=c.length)>limit){reply(413,{error:'The request is too large.'},{connection:'close'});return;}
        chunks.push(c);
      }
      let input;
      try {
        const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));
        input={parcel:data.parcel??rect(data.bounds),buildings:data.buildings??[]};
      }catch(error){return reply(400,{error:'Provide a GeoJSON parcel or four bounds: west, south, east, north.'});}
      reply(200,await service.measure(input,stop.signal));
    }catch(error){
      reply(error.status||500,{error:error.status?error.message:'The measurement could not be completed.'},
        error.retryAfter?{'retry-after':String(error.retryAfter)}:{});
    }finally{res.removeListener('close',closed);}
  });
  server.maxConnections=48;
  server.keepAliveTimeout=4000;
  return server;
}

if(process.argv[1]===fileURLToPath(import.meta.url)) {
  const service=createService();
  try{await service.load();}catch(error){console.error('Model startup failed:',error.message);process.exit(1);}
  const server=buildServer(service);
  const port=setting('PORT',8787,1,65535),host=process.env.HOST||'127.0.0.1';
  server.listen(port,host,()=>console.log('Plot Auto Lawn Size Calculator: http://'+host+':'+port));
  server.on('error',async error=>{console.error(error.message);await service.close();process.exit(1);});
  for(const signal of ['SIGTERM','SIGINT']) process.once(signal,()=>{
    server.close();server.closeAllConnections();void service.close();
  });
}
