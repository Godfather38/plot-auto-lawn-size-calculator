// Online smoke test: real public NAIP and exact bundled model, no private training data.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createService} from '../src/service.mjs';
import {buildServer} from '../server.mjs';
const service=createService(),server=buildServer(service);
try {
  await service.load();
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const root='http://127.0.0.1:'+server.address().port;
  assert.match(await (await fetch(root)).text(),/Plot Auto Lawn Size Calculator/);
  const r=await fetch(root+'/api/measure',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({bounds:[-73.96750,40.78137,-73.96612,40.78243]}),signal:AbortSignal.timeout(60000)});
  const x=await r.json();
  assert(r.ok,x.error);
  assert(x.lawnSqFt>0 && x.lawnSqFt<=x.lotSqFt);
  assert.equal(Buffer.from(x.labels,'base64').length,512*512);
  assert.equal(Buffer.from(x.previewImage,'base64').toString('ascii',12,16),'IHDR');
  console.log(JSON.stringify({test:'Central Park public example',lawnSqFt:x.lawnSqFt,lotSqFt:x.lotSqFt,treeClassSqFt:x.underTreesSqFt,ms:x.ms}));
} finally {
  if(server.listening){server.close();server.closeAllConnections();await once(server,'close');}
  await service.close();
}
