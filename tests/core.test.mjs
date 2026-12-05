import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';
import {EventEmitter,once} from 'node:events';
import {rect,parsePolygons} from '../src/geometry.mjs';
import {buildServer} from '../server.mjs';
import {createService} from '../src/service.mjs';
import {prepare} from '../src/kernel.mjs';

const parcel=rect([-73.96750,40.78137,-73.96612,40.78243]);
test('bounded WGS84 GeoJSON with correct coordinate ordering',()=>{
  assert.deepEqual(parsePolygons(parcel),[parcel.coordinates]);
  const p=rect([-73.9671,40.7815,-73.9667,40.7817]);
  assert.equal(parsePolygons({type:'Feature',geometry:{type:'MultiPolygon',coordinates:[p.coordinates]}}).length,1);
  assert.throws(()=>rect([2,1,0,3]));
  assert.throws(()=>parsePolygons({type:'Polygon',coordinates:[[[0,0],[0,91],[1,0],[0,0]]]}));
  assert.throws(()=>parsePolygons({type:'Polygon',coordinates:[[[0,0],[0,1],[1,0],[0,1]]]}));
  assert.throws(()=>parsePolygons(parcel,4));
});
test('USDA only, paired four-band crop, bounded 429 retry and image body',async(t)=>{
  const responses=[];
  t.mock.method(globalThis,'fetch',async url=>{
    const u=new URL(url);
    responses.push(u);
    if(responses.length===1)return new Response('rate limited',{status:429,headers:{'Retry-After':'1'}});
    return new Response(new Uint8Array(160),{headers:{'Content-Type':'image/png'}});
  });
  const asset=await prepare({parcel},Date.now()+4000,AbortSignal.timeout(4000));
  assert.equal(asset.rgb.byteLength,160);
  assert.equal(asset.ir.byteLength,160);
  assert.equal(responses.length,3);
  assert(responses.every(u=>u.hostname==='apps.geo.fpac.usda.gov'&&u.searchParams.get('size')==='512,512'));
  assert.deepEqual(responses.map(u=>u.searchParams.get('bandIds')),['0,1,2','3,0,1','0,1,2']);
  t.mock.restoreAll();
  t.mock.method(globalThis,'fetch',async()=>new Response(new Uint8Array(2_000_001),{headers:{'Content-Type':'image/png'}}));
  await assert.rejects(()=>prepare({parcel},Date.now()+4000),{status:502,message:'USDA response exceeded the image size limit.'});
});
test('limits simultaneous imagery, one model job, rejects over-capacity',async()=>{
  let d=0,dMax=0,m=0,mMax=0;
  class MockWorker extends EventEmitter{
    constructor(){super();queueMicrotask(()=>this.emit('message',{ready:true}));}
    postMessage({id}){mMax=Math.max(mMax,++m);setTimeout(()=>{m--;this.emit('message',{id,value:{ms:{picture:25,model:10}}});},10);}
    terminate(){this.emit('exit');return Promise.resolve();}
  }
  const service=createService({max:4,imageryJobs:2,deadlineMs:1000,modelWorker:()=>new MockWorker(),fetchImagery:async()=>{
    dMax=Math.max(dMax,++d);await sleep(25);d--;return {rgb:new ArrayBuffer(1),ir:new ArrayBuffer(1)};
  }});
  try{
    const work=Array.from({length:4},()=>service.measure({parcel}));
    await assert.rejects(()=>service.measure({parcel}),{status:503,retryAfter:3});
    assert.equal((await Promise.all(work)).length,4);
    assert.equal(dMax,2);assert.equal(mMax,1);
    const cancelled=new AbortController();
    cancelled.abort();
    await assert.rejects(()=>service.measure({parcel},cancelled.signal),{status:504});
  }finally{await service.close();}
});
test('browser entry point and API reject wrong origin, bad bounds, oversized bodies',async()=>{
  const server=buildServer({measure:async(input)=>({input})});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port;
  try{
    const page=await fetch(url);
    assert.equal(page.status,200);
    assert.match(await page.text(),/Plot Auto Lawn Size Calculator/);
    assert.equal((await fetch(url+'/app.js')).status,200);
    const post=(body,headers={})=>fetch(url+'/api/measure',{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
    const ans=await post({bounds:[-73.96750,40.78137,-73.96612,40.78243]});
    assert.equal(ans.status,200);
    assert.deepEqual((await ans.json()).input,{parcel,buildings:[]});
    assert.equal((await post({bounds:[1,1,0,0]})).status,400);
    assert.equal((await post({parcel},{origin:'https://example.com'})).status,403);
    assert.equal((await post({parcel,padding:'x'.repeat(66*1024)})).status,413);
  }finally{
    server.close();server.closeAllConnections();await once(server,'close');
  }
});
