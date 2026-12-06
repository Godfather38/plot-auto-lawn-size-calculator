
import http from 'node:http';
import {createReadStream} from 'node:fs';
import {stat,realpath} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {resolve,sep,extname} from 'node:path';

const publicRoot=await realpath(fileURLToPath(new URL('./public/',import.meta.url)));
const port=Number(process.env.PORT||8814);
const allowed=new Set(['127.0.0.1:'+port,'localhost:'+port]);
const routes=new Map([['/','calculator'],['/calculator','calculator']]);
const types={'.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.png':'image/png','.wasm':'application/wasm','.onnx':'application/octet-stream'};
const server=http.createServer({headersTimeout:5000,requestTimeout:10000},async(req,res)=>{
  const fail=(status)=>{res.writeHead(status,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store'});res.end(http.STATUS_CODES[status]);};
  if(!allowed.has(req.headers.host))return fail(403);
  if(!['GET','HEAD'].includes(req.method))return fail(405);
  try{
    const path=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
    const route=routes.get(path);
    if(!route&&(!/^\/[a-z0-9][a-z0-9_./-]*$/i.test(path)||path.slice(1).split('/').some(s=>!s||s.startsWith('.'))))return fail(404);
    const candidate=resolve(publicRoot,route||path.slice(1));
    const file=await realpath(candidate);
    if(!file.startsWith(publicRoot+sep))return fail(404);
    const type=route?'text/html; charset=utf-8':types[extname(file).toLowerCase()];
    const info=await stat(file);
    if(!info.isFile()||!type)return fail(404);
    res.writeHead(200,{
      'Content-Type':type,'Content-Length':info.size,'Cache-Control':'no-store',
      'X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex, nofollow',
      'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'credentialless',
    });
    if(req.method==='HEAD')return res.end();
    createReadStream(file).on('error',()=>res.destroy()).pipe(res);
  }catch{return fail(404);}
});
server.listen(port,'127.0.0.1',()=>console.log('Mowprint local preview: http://localhost:'+port+'/'));
