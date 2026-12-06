// Edit handles are only views of the full ring. These helpers never remove points.
(function (root) {
  "use strict";
  const dist = (a,b) => Math.hypot(a[0]-b[0],a[1]-b[1]);
  function gap(p,a,b) {
    const dx=b[0]-a[0], dy=b[1]-a[1], d=dx*dx+dy*dy;
    const t=d?Math.min(1,Math.max(0,((p[0]-a[0])*dx+(p[1]-a[1])*dy)/d)):0;
    return Math.hypot(p[0]-a[0]-t*dx,p[1]-a[1]-t*dy);
  }
  function pick(points,max=12) {
    const n=points.length;
    if(n<=8) return points.map((_,i)=>i);
    let a=0,b=0;
    for(let i=1;i<n;i++) if(points[i][0]<points[a][0] || (points[i][0]===points[a][0]&&points[i][1]<points[a][1])) a=i;
    for(let i=0;i<n;i++) if(dist(points[a],points[i])>dist(points[a],points[b])) b=i;
    if(a===b) return [0,Math.floor(n/3),Math.floor(2*n/3)];
    // Prefer the true bends over every stair-step. Keep the two seed points and
    // split whichever remaining run departs most from the straight edge.
    const keep=[a,b].sort((x,y)=>x-y), tolerance=Math.max(.28,dist(points[a],points[b])*.01);
    while(keep.length<max) {
      let best=-1,err=-1;
      for(let q=0;q<keep.length;q++){
        const x=keep[q],y=keep[(q+1)%keep.length];
        for(let i=(x+1)%n;i!==y;i=(i+1)%n){
          const e=gap(points[i],points[x],points[y]);
          if(e>err){best=i;err=e;}
        }
      }
      if(best<0||(keep.length>=4&&err<tolerance)) break;
      keep.push(best);keep.sort((x,y)=>x-y);
    }
    return keep;
  }
  function weights(points,anchors,index){
    const n=points.length,k=anchors.indexOf(index), out=new Float64Array(n);
    if(k<0||anchors.length<3) return out;
    out[index]=1;
    for(const step of [-1,1]){
      const stop=anchors[(k+step+anchors.length)%anchors.length];
      let length=0, prev=index;const arc=[];
      for(let i=(index+step+n)%n;i!==stop;i=(i+step+n)%n){
        length+=dist(points[prev],points[i]);arc.push([i,length]);prev=i;
      }
      length+=dist(points[prev],points[stop]);
      if(length>0)for(const [i,d] of arc){const t=1-d/length;out[i]=t*t*(3-2*t);}
    }
    return out;
  }
  const api={pick,weights};
  if(typeof module==="object"&&module.exports)module.exports=api;else root.PlotEditHandles=api;
})(globalThis);
