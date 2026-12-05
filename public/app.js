const qs=(id)=>document.getElementById(id);
const form=qs('measure'), image=qs('map'), ctx=image.getContext('2d');
const size=512, ft=10.7639, fmt=new Intl.NumberFormat('en-US');
let result=null, mask=null, base=null, count=0, active=null, stroke=null, history=[];
const status=(t)=>{qs('status').textContent=t;};
const encode=(v)=>{let s='';for(let i=0;i<v.length;i+=8192)s+=String.fromCharCode(...v.subarray(i,i+8192));return btoa(s);};
const decode=(v)=>Uint8Array.from(atob(v),c=>c.charCodeAt(0));
function displayCount(){qs('lawn').textContent=fmt.format(Math.round(count*result.metresPerPixel**2*ft));}
let pending=false;
function paint(){
  if(pending)return;
  pending=true;
  requestAnimationFrame(()=>{
    pending=false;
    if(!base)return;
    // Color only the current lawn pixels and tree-class pixels; background stays USDA RGB.
    const b=new ImageData(new Uint8ClampedArray(base.data),size,size), px=b.data;
    for(let i=0;i<mask.length;i++){
      const lawn=mask[i];
      if(!lawn&&result.labels[i]!==2)continue;
      const k=4*i,f=.54,c=lawn?[79,227,100]:[55,190,220];
      px[k]=px[k]*(1-f)+c[0]*f;
      px[k+1]=px[k+1]*(1-f)+c[1]*f;
      px[k+2]=px[k+2]*(1-f)+c[2]*f;
    }
    ctx.putImageData(b,0,0);
  });
}
function selectMode(mode){
  active=active===mode?null:mode;
  for(const id of ['add','erase'])qs(id).setAttribute('aria-pressed',String(active===id));
}
for(const id of ['add','erase'])qs(id).addEventListener('click',()=>selectMode(id));
qs('example').addEventListener('click',()=>{
  for(const [id,v] of Object.entries({west:-73.96750,east:-73.96612,south:40.78137,north:40.78243}))qs(id).value=v;
  qs('parcel').value='';qs('buildings').value='';
  status('Great Lawn area, Central Park, NYC. Press Measure lawn to load USDA imagery.');
});
form.addEventListener('submit',async(e)=>{
  e.preventDefault();
  const submit=qs('submit');
  try{
    const body={};
    if(qs('parcel').value.trim())body.parcel=JSON.parse(qs('parcel').value);
    else {
      const fields=['west','south','east','north'].map(id=>qs(id).value.trim());
      if(fields.some(v=>!v))throw Error('Fill in the four bounds, choose the park example, or paste GeoJSON.');
      body.bounds=fields.map(Number);
    }
    if(qs('buildings').value.trim())body.buildings=JSON.parse(qs('buildings').value);
    submit.disabled=true;
    status('Fetching USDA imagery and measuring lawn…');
    const r=await fetch('/api/measure',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(95000)});
    const x=await r.json();
    if(!r.ok)throw Error(x.error||'Measurement failed.');
    const labels=decode(x.labels);
    if(labels.length!==size*size)throw Error('The model returned an unexpected mask size.');
    const png=await createImageBitmap(new Blob([decode(x.previewImage)],{type:'image/png'}));
    ctx.drawImage(png,0,0,size,size);
    png.close();
    base=ctx.getImageData(0,0,size,size);
    result={...x,labels};delete result.previewImage;
    mask=Uint8Array.from(labels,b=>b===1?1:0);
    count=mask.reduce((sum,v)=>sum+v,0);
    stroke=null;history=[];
    if(active)selectMode(active);
    qs('undo').disabled=true;
    qs('tree').textContent=fmt.format(x.underTreesSqFt);
    qs('lot').textContent=fmt.format(x.lotSqFt);
    qs('preview').hidden=false;qs('stats').hidden=false;qs('empty').hidden=true;
    displayCount();paint();
    status('Measurement ready. You can paint or erase lawn within the selected lot.'+
      (body.buildings?.length?'':' No building footprints were supplied.'));
  }catch(err){
    status(err instanceof SyntaxError?'That text is not valid JSON.':err.message||'Measurement failed.');
  }finally{submit.disabled=false;}
});
function point(ev){
  const r=image.getBoundingClientRect();
  return [Math.round((ev.clientX-r.left)*size/r.width),Math.round((ev.clientY-r.top)*size/r.height)];
}
function dab([x,y]){
  const radius=Number(qs('brush').value),value=active==='add'?1:0;
  for(let row=Math.max(0,y-radius);row<=Math.min(size-1,y+radius);row++)
    for(let col=Math.max(0,x-radius);col<=Math.min(size-1,x+radius);col++){
      const i=row*size+col;
      if((row-y)**2+(col-x)**2>radius**2||!result.labels[i]||mask[i]===value)continue;
      if(!stroke.changed.has(i))stroke.changed.set(i,mask[i]);
      count+=value-mask[i];mask[i]=value;
    }
}
image.addEventListener('pointerdown',ev=>{
  if(!active||!mask||stroke||ev.button!==0)return;
  image.setPointerCapture(ev.pointerId);
  stroke={pointer:ev.pointerId,last:point(ev),changed:new Map()};
  dab(stroke.last);displayCount();paint();
});
image.addEventListener('pointermove',ev=>{
  if(stroke?.pointer!==ev.pointerId)return;
  const now=point(ev), [x,y]=stroke.last, dx=now[0]-x, dy=now[1]-y;
  const steps=Math.min(1024,Math.max(Math.abs(dx),Math.abs(dy)));
  for(let i=1;i<=steps;i++)dab([Math.round(x+dx*i/steps),Math.round(y+dy*i/steps)]);
  stroke.last=now;displayCount();paint();
});
const finish=ev=>{
  if(stroke?.pointer!==ev.pointerId)return;
  if(stroke.changed.size){history.push(stroke.changed);if(history.length>12)history.shift();qs('undo').disabled=false;}
  stroke=null;
};
image.addEventListener('pointerup',finish);
image.addEventListener('pointercancel',finish);
image.addEventListener('lostpointercapture',finish);
qs('undo').addEventListener('click',()=>{
  if(stroke||!history.length)return;
  for(const [i,value] of history.pop()){count+=value-mask[i];mask[i]=value;}
  qs('undo').disabled=!history.length;displayCount();paint();
});
qs('save').addEventListener('click',()=>{
  if(!result)return;
  const {lawnSqFt,labels,...meta}=result;
  const payload={...meta,maskSize:size,maskBoundsCrs:'EPSG:3857',modelLawnSqFt:lawnSqFt,lawnSqFt:Math.round(count*result.metresPerPixel**2*ft),modelLabels:encode(labels),editedLawnMask:encode(mask)};
  const url=URL.createObjectURL(new Blob([JSON.stringify(payload,null,2)],{type:'application/json'}));
  const a=document.createElement('a');
  a.href=url;a.download='plot-auto-result.json';a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
});
