
(function(){
  "use strict";

  function fatal(msg){
    var f=document.getElementById("fatal");
    if(f){ f.textContent=msg; f.style.display="block"; }
  }
  if(typeof L==="undefined"){ fatal("Map library (Leaflet) didn't load. If you're offline, this tool needs an internet connection to fetch the map libraries and satellite tiles."); return; }
  if(typeof turf==="undefined"){ fatal("Area library (Turf.js) didn't load. Check your connection and reload."); return; }

  // ---- state ----
  var mode="add", unit="ft2";
  var shapes=[], seq=0;
  var M2_TO_FT2=10.7639104167, M2_TO_AC=0.000247105381;

  // drawing state
  var drawing=false, pts=[], tempPoly=null, tempLine=null, vertexMarkers=[];

  // address pin state
  var addressMarker=null, pinLatLng=null, showPin=true;
  var lawnRequest=null, pendingLawn=null;
  var lawnButton=document.getElementById("measureLawn"), pinParcel=null, addressEdited=false;
  var lawnStatus=document.getElementById("lawnStatus");

  // line-measure state
  var lines=[], lineSeq=0, drawKind="area";

  // ---- map ----
  const demoLocation=[28.53990,-81.34824];
  var map=L.map("map",{zoomControl:true,attributionControl:true}).setView(demoLocation,17);
  map.zoomControl.setPosition("topright");
  document.getElementById("autoLabels").addEventListener("change",e=>map.getContainer().classList.toggle("quiet-auto-labels",!e.target.checked));

  // Basemap imagery is independent of the measurement and shape layers.
  const naipTiles=L.tileLayer("",{maxZoom:21,maxNativeZoom:19,tileSize:512,keepBuffer:0,updateWhenIdle:true,attribution:"USDA NAIP"});
  naipTiles.getTileUrl=function(coords){
    const pixel=L.point(coords.x,coords.y).multiplyBy(512);
    const project=point=>L.CRS.EPSG3857.project(map.unproject(point,coords.z));
    const nw=project(pixel), se=project(pixel.add([512,512]));
    const params=new URLSearchParams({
      bbox:[nw.x,se.y,se.x,nw.y].join(","),bboxSR:3857,imageSR:3857,
      size:"512,512",format:"jpg",bandIds:"0,1,2",adjustAspectRatio:"false",f:"image"
    });
    return "https://apps.geo.fpac.usda.gov/geo-imagery/rest/services/naip/conus_naip/ImageServer/exportImage?"+params;
  };
  naipTiles.addTo(map);
import('./map-preview.js').then(m=>m.mountReferenceMap(L,map,naipTiles)).catch(e=>console.warn('Reference map unavailable',e));
  var inferredLayer=null, inferredShapes=null;
  var inferredControl=document.getElementById("inferredControl");
  var showInferred=document.getElementById("showInferred");
  showInferred.addEventListener("change",function(){
    if(!inferredLayer) return;
    if(showInferred.checked) inferredLayer.addTo(map);
    else map.removeLayer(inferredLayer);
    render();
  });
  var group=new L.FeatureGroup().addTo(map);
  var lineGroup=new L.FeatureGroup().addTo(map);

  // ---- helpers ----
  function getCss(v){ return getComputedStyle(document.documentElement).getPropertyValue(v).trim(); }
  function colorFor(t){ return t==="add"?getCss("--add"):getCss("--sub"); }
  /* ---- Plain outlines ("Plain mode") ----------------------------------
     Off: areas get a solid stroke and a translucent yellow fill, and while
          you trace, the shape is auto-closed back to the first point.
     On:  areas get a dotted stroke and no fill at all, and tracing shows only
          the open path you have clicked - no line running back to the first
          point. You close the shape yourself. It reads like the hedge/line
          tool instead of a highlighted region.
     This is purely how things look. Areas, subtractions, overlaps and every
     number in the panel are calculated the same way in both modes. */
  var plainOutlines=false;
  try{ plainOutlines=localStorage.getItem("plot-plain-outlines-v1")==="1"; }catch(ePO){}

  function outlineDash(){ return plainOutlines?"6,5":null; }
  function styleFor(t){
    var c=colorFor(t);
    if(plainOutlines) return {color:c,weight:2,opacity:.95,fill:false,dashArray:"6,5"};
    return {color:c,weight:2,opacity:1,fill:true,fillColor:c,fillOpacity:0.18,dashArray:null};
  }
  const groupNames={lawn:"Visible lawn",crown:"Tree crowns",regular:"Measured lawn"};
  const expandedGroups=new Set();
  const groupControls=new Map();
  const paletteKey="plot-shape-colors-v1";
  let groupColors={};
  const validColor=value=>typeof value==="string" && /^#[0-9a-f]{6}$/i.test(value);
  function readPalette(values){
    return Object.fromEntries(Object.keys(groupNames).filter(key=>validColor(values?.[key])).map(key=>[key,values[key]]));
  }
  try{groupColors=readPalette(JSON.parse(localStorage.getItem(paletteKey)));}catch{}
  function savePalette(){try{localStorage.setItem(paletteKey,JSON.stringify(groupColors));}catch{}}
  function shapeGroup(props){
    if(props?.plotAutoCrown)return "crown";
    if(props?.plotAuto)return "lawn";
    return props?.automaticLawn?"regular":null;
  }
  function groupColor(key){return groupColors[key]||getCss(key==="crown"?"--crown":"--add");}
  function areaStyle(properties){
    const style=styleFor("add");
    if(properties?.plotAutoCrown){
      style.color=style.fillColor=getCss("--crown");
      style.dashArray="5,3";
    }
    const key=shapeGroup(properties);
    if(validColor(properties?.plotColor))style.color=style.fillColor=properties.plotColor;
    else if(key && groupColors[key])style.color=style.fillColor=groupColors[key];
    return style;
  }
  function lineStyle(properties){ return {color:validColor(properties?.plotColor)?properties.plotColor:getCss("--len"),weight:3,opacity:.95,dashArray:outlineDash()}; }

  var pinIcon=L.divIcon({
    className:"addr-pin",
    iconSize:[30,38], iconAnchor:[15,37], tooltipAnchor:[0,-30],
    html:'<div class="pin-wrap"><span class="pin-pulse"></span>'+
         '<svg width="30" height="38" viewBox="0 0 30 38" xmlns="http://www.w3.org/2000/svg">'+
         '<path d="M15 1.5C8.1 1.5 2.5 7.1 2.5 14c0 8.7 12.5 22.5 12.5 22.5S27.5 22.7 27.5 14C27.5 7.1 21.9 1.5 15 1.5z" '+
         'fill="#acd2ff" stroke="#142848" stroke-width="2"/>'+
         '<circle cx="15" cy="14" r="5" fill="#101010"/></svg></div>'
  });

  function placePin(lat,lng,parcel){

    var changed=pinLatLng&&(Math.abs(pinLatLng[0]-lat)>1e-6||Math.abs(pinLatLng[1]-lng)>1e-6);
    if(changed){cancelLawnMeasurement();if(scopeLayer){scopeLayer.remove();scopeLayer=null;}}
    pinLatLng=[lat,lng];
    pinParcel=parcel||null;
    if(!addressMarker){
      addressMarker=L.marker(pinLatLng,{icon:pinIcon,keyboard:false,zIndexOffset:1000});
      addressMarker.bindTooltip("Searched address",{direction:"top",className:"area-label",offset:[0,-4]});
    } else {
      addressMarker.setLatLng(pinLatLng);
    }
    if(showPin && !map.hasLayer(addressMarker)) addressMarker.addTo(map);
    if(changed){
      confirmedZero=false;
      lawnStatus.textContent="";
      if(editing&&editing.obj.automaticLawn) endEditSession();
      removeAutomaticLawnShapes();
      render();
    }

  }

  function convert(m2){ if(unit==="m2")return m2; if(unit==="ac")return m2*M2_TO_AC; return m2*M2_TO_FT2; }
  function unitLabel(){ return unit==="m2"?"m\u00b2":unit==="ac"?"ac":"ft\u00b2"; }
  function fmt(val){ var d=unit==="ac"?3:0; return val.toLocaleString(undefined,{minimumFractionDigits:d,maximumFractionDigits:d}); }
  function labelText(m2){ return fmt(convert(m2))+" "+unitLabel(); }

  function lenUnit(){ return unit==="m2"?"m":"ft"; }                 // acres & ft2 -> feet
  function convertLen(m){ return unit==="m2"? m : m*3.280839895; }
  function lenText(m){
    var v=convertLen(m); var d=v<100?1:0;
    return v.toLocaleString(undefined,{minimumFractionDigits:d,maximumFractionDigits:d})+" "+lenUnit();
  }

  function toast(msg){
    var t=document.getElementById("toast");
    t.textContent=msg; t.classList.add("show");
    clearTimeout(toast._t); toast._t=setTimeout(function(){ t.classList.remove("show"); },2800);
  }

  // ---- native polygon drawing ----
  function setDrawingUI(on){
    var ab=document.getElementById("draw"), lb=document.getElementById("drawLine");
    var areaOn=on&&drawKind==="area", lineOn=on&&drawKind==="line";
    ab.classList.toggle("drawing",areaOn);
    ab.classList.toggle("sub",areaOn&&mode==="sub");
    lb.classList.toggle("drawing",lineOn);
    lb.classList.toggle("line",lineOn);
    document.getElementById("drawTxt").textContent=areaOn?"Finish outline":"Draw lawn";
    document.getElementById("drawLineTxt").textContent=lineOn?"Finish line":"Measure line";
    const cut=document.getElementById("cutLawn");
    cut.textContent=areaOn&&mode==="sub"?"Finish cut":"Cut out an area";
    cut.classList.toggle("drawing",areaOn&&mode==="sub");
    cut.classList.toggle("sub",areaOn&&mode==="sub");
    document.getElementById("editPrimary").disabled=on||!!editing;
    map.getContainer().classList.toggle("drawing",on);
  }

  function clearTemp(){
    if(tempPoly){ map.removeLayer(tempPoly); tempPoly=null; }
    if(tempLine){ map.removeLayer(tempLine); tempLine=null; }
    vertexMarkers.forEach(function(m){ map.removeLayer(m); });
    vertexMarkers=[];
  }

  function tempColor(){ return drawKind==="line"?getCss("--len"):colorFor(mode); }

  var CLOSE_PX=16;   // how near the first corner counts as "close the shape"

  /* Rotate a resolved ring so it begins at the corner you clicked first. Drawn
     as a polyline that ring renders every edge except the one back to that
     corner - so the trace stays open exactly where you close it, no matter how
     the corners got reordered. */
  function openFrom(ring,anchor){
    var i=ring.indexOf(anchor);
    return i>0 ? ring.slice(i).concat(ring.slice(0,i)) : ring;
  }

  // is the cursor over the first corner, i.e. would a click close the shape?
  function overFirst(hover){
    if(!hover||drawKind!=="area"||pts.length<3) return false;
    try{ return map.latLngToContainerPoint(pts[0])
                  .distanceTo(map.latLngToContainerPoint(hover))<CLOSE_PX; }
    catch(e){ return false; }
  }

  function redrawTemp(hover){
    clearTemp();
    var c=tempColor();
    var rubber=pts.slice();
    if(hover) rubber.push(hover);
    /* Once an area has three corners the polygon itself is the preview, so the
       open click-order path is dropped: with corners clicked out of order the
       two would draw different shapes and the preview would lie. */
    var openPath=(drawKind==="line")||rubber.length<3;
    if(rubber.length>=2 && openPath){
      tempLine=L.polyline(rubber,{color:c,weight:drawKind==="line"?3:2,dashArray:"4,5"}).addTo(map);
      if(drawKind==="line"){
        var m=0; try{ m=turf.length(tempLine.toGeoJSON(),{units:"kilometers"})*1000; }catch(e){ m=0; }
        tempLine.bindTooltip(lenText(m),{permanent:true,direction:"center",className:"area-label line",opacity:1}).openTooltip();
      }
    }
    /* Preview the shape you will actually end up with - same resolveRing() the
       finish uses, so corners clicked out of order show un-folded here rather
       than as a bowtie, and the running square footage is the real one.

       Plain-outline mode draws that same resolved ring as an open path: every
       edge except the one running back to your first corner. You keep tracing
       and close it yourself, but the corners are still ordered for you, so the
       trace never crosses itself on the way there. */
    if(drawKind==="area" && rubber.length>=3){
      var ring=resolveRing(rubber).ring;
      var st=styleFor(mode); st.dashArray="4,5";
      tempPoly=plainOutlines
        ? L.polyline(openFrom(ring,pts[0]),st).addTo(map)
        : L.polygon(ring,st).addTo(map);
      // area always comes from the closed ring, even when the last edge is unseen
      var a=0; try{ a=turf.area(L.polygon(ring).toGeoJSON()); }catch(eA){ a=0; }
      if(a>0.5){
        tempPoly.bindTooltip(labelText(a),{permanent:true,direction:"center",className:"area-label "+mode,opacity:1}).openTooltip();
      }
    }
    /* The first corner is the one you click to finish, so it lights up as soon
       as the cursor is close enough for that click to land. */
    var ready=overFirst(hover);
    pts.forEach(function(ll,i){
      var emph=(drawKind==="area"&&i===0);
      var hot=emph&&ready;
      var vm=L.circleMarker(ll,{
        radius:hot?9:(emph?6:4), color:c,
        fillColor:hot?c:"#0c0e10", fillOpacity:1, weight:hot?3:2
      }).addTo(map);
      if(emph){
        vm.on("click",function(ev){ L.DomEvent.stopPropagation(ev); if(pts.length>=3) finishDraw(); });
        vm.on("mousedown",function(ev){ L.DomEvent.stopPropagation(ev); });
      }
      vertexMarkers.push(vm);
    });
  }

  function onMapClick(e){
    if(!drawing) return;
    if(drawKind==="area" && pts.length>=3){
      var p0=map.latLngToContainerPoint(pts[0]);
      var pc=map.latLngToContainerPoint(e.latlng);
      if(p0.distanceTo(pc)<CLOSE_PX){ finishDraw(); return; }
    } else if(drawKind==="line" && pts.length>=2){
      var pl=map.latLngToContainerPoint(pts[pts.length-1]);
      var pcl=map.latLngToContainerPoint(e.latlng);
      if(pl.distanceTo(pcl)<14){ finishDraw(); return; }   // click last point again to end
    }
    pts.push(e.latlng);
    redrawTemp();
  }
  function onMapMove(e){ if(drawing&&pts.length>0) redrawTemp(e.latlng); }

  function onKey(e){
    if(!drawing) return;
    if(e.target&&e.target.id==="addr") return;
    if(e.key==="Enter"){ e.preventDefault(); finishDraw(); }
    else if(e.key==="Escape"){ e.preventDefault(); cancelDraw(); }
    else if(e.key==="Backspace"){ e.preventDefault(); pts.pop(); redrawTemp(); }
  }

  function startDraw(kind){
    if(editing){ commitEdit(); if(editing) return; }
    if(drawing){ var was=drawKind; stopDraw(); if(was===kind) return; }
    drawKind=kind; drawing=true; pts=[];
    map.doubleClickZoom.disable();
    map.on("click",onMapClick);
    map.on("mousemove",onMapMove);
    map.on("dblclick",finishDraw);
    document.addEventListener("keydown",onKey);
    setDrawingUI(true);
    toast(kind==="line"
      ? "Click along what you're measuring. Double-click, Enter, or click the last point to finish."
      : (mode==="sub"
        ? "Trace the house, driveway, or beds \u2014 it carves out of any lawn shape it overlaps."
        : "Click points around the lawn. Click the first dot or press Enter to finish."));
  }

  function stopDraw(){
    drawing=false;
    map.off("click",onMapClick);
    map.off("mousemove",onMapMove);
    map.off("dblclick",finishDraw);
    document.removeEventListener("keydown",onKey);
    map.doubleClickZoom.enable();
    clearTemp(); pts=[];
    setDrawingUI(false);
    queueMicrotask(applyMeasuredLawn);
  }
  function cancelDraw(){ stopDraw(); }

  /* Corners clicked out of order make the polygon fold back over itself (a
     bowtie), and the shape used to be rejected outright. Sorting the corners by
     their angle around the middle un-folds them, which is what someone meant
     when they dropped the corners in whatever order they spotted them.
     Used only as a rescue: a shape that is already clean keeps the exact order
     it was clicked, so a deliberately concave outline is never rearranged. */
  /* Ordering dropped corners into the outline that was meant.

     There is only one case where that can be done honestly. If the corners sit
     in convex position - none of them tucked inside the others - then exactly
     one simple polygon passes through them, the hull order, and reordering to
     it is provably right rather than a guess.

     The moment one corner sits inside the others the lot is concave, and many
     different simple outlines fit the same corners with no way to tell which
     was meant. Earlier builds guessed anyway, by angle about the middle and
     then by shortest tour. Both produce a tidy, non-crossing polygon that is
     simply the wrong lot - that is where the lines fanning across the middle
     came from. Measured on an L whose centre of gravity falls in the notch,
     both returned 55,000 sq units against a true 50,000, and the shortest tour
     was genuinely shorter than the real boundary (1148 vs 1200), so no amount
     of tuning recovers it. So we no longer guess: click order stands, and a
     crossing outline is reported instead of quietly replaced. */
  function hullOrder(latlngs){
    var k=Math.cos(latlngs[0].lat*Math.PI/180);      // longitude is shorter up here
    var pts2=latlngs.map(function(p){ return {ll:p, x:p.lng*k, y:p.lat}; });
    pts2.sort(function(a,b){ return a.x-b.x || a.y-b.y; });
    function cross(o,a,b){ return (a.x-o.x)*(b.y-o.y)-(a.y-o.y)*(b.x-o.x); }
    function half(src){
      var h=[];
      for(var i=0;i<src.length;i++){
        while(h.length>=2 && cross(h[h.length-2],h[h.length-1],src[i])<0) h.pop();
        h.push(src[i]);
      }
      return h;
    }
    var lo=half(pts2), hi=half(pts2.slice().reverse());
    return lo.slice(0,-1).concat(hi.slice(0,-1));
  }

  // the hull order when every corner is on the hull; null when it is ambiguous
  function convexOrder(latlngs){
    var h=hullOrder(latlngs);
    if(h.length!==latlngs.length) return null;
    return h.map(function(o){ return o.ll; });
  }

  /* The single place that decides what ring a set of clicked corners makes.
     Both the live preview and the finished shape go through it, so what you
     see while tracing is exactly what you get when you close it.
       fixed   - corners were out of order and got un-folded
       crossed - still crosses itself even reordered; not a usable shape */
  function resolveRing(latlngs){
    var out={ring:latlngs,fixed:false,crossed:false};
    if(latlngs.length<3) return out;
    try{
      if(!turf.kinks(L.polygon(latlngs).toGeoJSON()).features.length) return out;
      var c=convexOrder(latlngs);
      if(c && !turf.kinks(L.polygon(c).toGeoJSON()).features.length){
        out.ring=c; out.fixed=true; return out;
      }
      out.crossed=true;
    }catch(eR){}
    return out;
  }

  function finishDraw(){
    if(!drawing) return;
    var latlngs=pts.slice();
    var kind=drawKind;
    if(kind==="line"){
      if(latlngs.length<2){ stopDraw(); return; }
      var pl=L.polyline(latlngs,lineStyle());
      var m=0; try{ m=turf.length(pl.toGeoJSON(),{units:"kilometers"})*1000; }catch(err){ m=0; }
      stopDraw();
      if(!m||m<0.05){ toast("That line was too short to measure."); return; }
      pushUndo();
      registerLine(pl,m);
      render();
      return;
    }
    // area
    if(latlngs.length<3){ stopDraw(); return; }
    var type=mode;
    stopDraw();
    var res=resolveRing(latlngs);
    if(res.crossed){
      toast("These corners cross \u2014 on a shape with a notch, click them in order around the edge.");
      return;
    }
    if(res.fixed) toast("Corners were out of order \u2014 straightened it out.");
    latlngs=res.ring;
    var geo=L.polygon(latlngs).toGeoJSON();
    var m2=0;
    try{ m2=turf.area(geo); }catch(err2){ m2=0; }
    if(!m2||m2<0.5){ toast("That shape was too small to measure."); return; }
    if(type==="sub"){ carve(geo); return; }
    pushUndo();
    addShapeFromGeoJSON(geo);
    render();
  }

  // ---- shape factory (handles polygons with holes + restored geometry) ----
  function addShapeFromGeoJSON(geo){
    var m2=preparedLawnAreas.get(geo);
    if(m2===undefined) try{ m2=turf.area(geo); }catch(e){ m2=0; }
    if(!m2||m2<0.5) return null;
    var layer=L.geoJSON(geo,{style:areaStyle(geo.properties)}).getLayers()[0];
    group.addLayer(layer);
    layer.bindTooltip(labelText(m2),{permanent:true,direction:"center",className:"area-label "+(geo.properties?.plotAutoCrown?"crown":"add")+(geo.properties?.automaticLawn?" auto-piece-label":""),opacity:1}).openTooltip();
    var s={id:++seq,layer:layer,type:"add",m2:m2,automaticLawn:geo.properties?.automaticLawn===true};
    layer.on("click",function(e){
      if(drawing||dropping) return;
      if(e.originalEvent) L.DomEvent.stopPropagation(e.originalEvent);
      if(editing&&editing.layer===layer){ if(!addCompactPin(e.latlng))commitEdit(); return; }
      startEdit(s,"area");
    });
    confirmedZero=false;shapes.push(s);
    return s;
  }

  function registerLine(pl,m){
    lineGroup.addLayer(pl);
    pl.bindTooltip(lenText(m),{permanent:true,direction:"center",className:"area-label line",opacity:1}).openTooltip();
    var l={id:++lineSeq,layer:pl,m:m};
    pl.on("click",function(e){
      if(drawing||dropping) return;
      if(e.originalEvent) L.DomEvent.stopPropagation(e.originalEvent);
      if(editing&&editing.layer===pl){ commitEdit(); return; }
      startEdit(l,"line");
    });
    lines.push(l);
    return l;
  }

  // ---- vertex editing (handles holes and split pieces from carves) ----
  var editing=null;
  function isLL(x){ return x && typeof x.lat==="number" && typeof x.lng==="number"; }
  function collectRings(arr,out){
    if(!arr||!arr.length) return out;
    if(isLL(arr[0])) out.push(arr);
    else arr.forEach(function(a){ collectRings(a,out); });
    return out;
  }
  var vIcon=L.divIcon({className:"vtx",iconSize:[12,12]});
  var mIcon=L.divIcon({className:"vtx mid",iconSize:[10,10]});

  // Clipping raster cells and cutouts can leave rings touching at a corner.
  // Remember the original edge pairs so a drag elsewhere can keep that contact.
  function someEditIntersection(geo, visit){
    var edges=[];
    var polygons=geo.geometry.type==="MultiPolygon"?geo.geometry.coordinates:[geo.geometry.coordinates];
    polygons.forEach(function(polygon,pi){
      polygon.forEach(function(ring,ri){
        for(var i=0;i<ring.length-1;i++){
          var a=ring[i],b=ring[i+1];
          edges.push({a:a,b:b,ring:ring,index:i,key:JSON.stringify([pi,ri,a,b])});
        }
      });
    });
    for(var i=0;i<edges.length;i++){
      var p=edges[i];
      for(var j=i+1;j<edges.length;j++){
        var q=edges[j];
        if(p.ring===q.ring && (q.index===p.index+1 ||
            (p.index===0 && q.index===p.ring.length-2))) continue;
        if(Math.max(p.a[0],p.b[0])<Math.min(q.a[0],q.b[0]) ||
           Math.max(q.a[0],q.b[0])<Math.min(p.a[0],p.b[0]) ||
           Math.max(p.a[1],p.b[1])<Math.min(q.a[1],q.b[1]) ||
           Math.max(q.a[1],q.b[1])<Math.min(p.a[1],p.b[1])) continue;
        var hit=turf.kinks(turf.multiLineString([[p.a,p.b],[q.a,q.b]])).features[0];
        if(!hit) continue;
        if(visit(p,q,hit.geometry.coordinates)) return true;
      }
    }
    return false;
  }

  function originalEditContacts(geo){
    if(!turf.kinks(geo).features.length) return null;
    var contacts=new Set();
    someEditIntersection(geo,function(p,q,at){
      if([p.a,p.b,q.a,q.b].some(function(v){return v[0]===at[0] && v[1]===at[1];}))
        contacts.add(p.key+"|"+q.key);
    });
    return contacts.size?contacts:null;
  }

  function editCrosses(geo){
    if(!editing.contacts) return turf.kinks(geo).features.length>0;
    return someEditIntersection(geo,function(p,q){return !editing.contacts.has(p.key+"|"+q.key);});
  }

  // The simple controls never simplify the stored polygon. Each ring keeps its
  // own pins, and only vertices between two neighboring pins follow a drag.
  var editControls=document.getElementById("plotEditControls");
  var editToggle=document.getElementById("plotEditToggle");
  var editHint=document.getElementById("plotEditHint");
  function ringSize(ring,closed){
    return ring.length-(closed&&ring.length>1&&ring[0].equals(ring[ring.length-1],0)?1:0);
  }
  function projectedEditPoints(ring,size){
    var scale=Math.cos(ring[0].lat*Math.PI/180)*111320;
    return ring.slice(0,size).map(function(p){return [p.lng*scale,p.lat*111320];});
  }
  function isCompactEdit(){return editing&&editing.compactCapable&&!editing.allPoints;}
  function syncEditControls(){
    document.getElementById("editActionBar").hidden=!editing;
    editControls.hidden=!editing||!editing.compactCapable;
    if(editControls.hidden)return;
    editToggle.textContent=editing.allPoints?"Show fewer points":"Show all points";
    editHint.textContent=editing.allPoints?"Drag one point at a time.":"Drag a pin to adjust its edge. Tap the outline to add a pin.";
  }
  editToggle.addEventListener("click",function(){
    if(!editing)return;
    clearHandles(); editing.allPoints=!editing.allPoints;
    buildHandles(); syncEditControls();
  });
  function ringPins(ring,ri,closed){
    var n=ringSize(ring,closed), selected=editing.pins.get(ri);
    if(!selected||selected.length<3||selected.some(function(i){return i>=n;})){
      selected=PlotEditHandles.pick(projectedEditPoints(ring,n));
      editing.pins.set(ri,selected);
    }
    return selected;
  }
  function addCompactPin(point){
    if(!isCompactEdit()||!point)return false;
    if(editing.kinked)return true;
    var rings=collectRings(editing.layer.getLatLngs(),[]), p=map.latLngToLayerPoint(point), nearest=null;
    rings.forEach(function(ring,ri){
      var n=ringSize(ring,true);
      for(var i=0;i<n;i++){
        var j=(i+1)%n,a=map.latLngToLayerPoint(ring[i]),b=map.latLngToLayerPoint(ring[j]);
        var dx=b.x-a.x,dy=b.y-a.y,den=dx*dx+dy*dy;
        var t=den?Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.y-a.y)*dy)/den)):0;
        var d=Math.hypot(p.x-a.x-t*dx,p.y-a.y-t*dy);
        if(d<=12&&(!nearest||d<nearest.d))nearest={ring:ring,ri:ri,i:i,j:j,t:t,d:d,length:Math.sqrt(den)};
      }
    });
    if(!nearest)return false;
    var q=nearest, pins=ringPins(q.ring,q.ri,true).slice(), index;
    if(q.t*q.length<=5)index=q.i;
    else if((1-q.t)*q.length<=5)index=q.j;
    else {
      // Insert on the existing edge, not at the mouse, to keep the outline.
      index=q.i+1;
      var a=q.ring[q.i],b=q.ring[q.j];
      q.ring.splice(index,0,L.latLng(a.lat+(b.lat-a.lat)*q.t,a.lng+(b.lng-a.lng)*q.t));
      pins=pins.map(function(i){return i>=index?i+1:i;});
      // Dividing an unchanged edge can change its ID; keep its inherited contacts.
      if(editing.contacts){editing.layer.setLatLngs(editing.layer.getLatLngs());editing.contacts=originalEditContacts(editing.layer.toGeoJSON(false));}
      refreshEditLayer();
    }
    if(!pins.includes(index))pins.push(index);
    pins.sort(function(a,b){return a-b;});
    editing.pins.set(q.ri,pins);
    buildHandles();
    return true;
  }
  function compactTopologyOK(geo, before){
    try { return compactTopologyIsValid(geo,before); } catch(e) { return false; }
  }
  function compactTopologyIsValid(geo, before){
    if(editCrosses(geo)||turf.area(geo)<0.5)return false;
    var polys=geo.geometry.type==="MultiPolygon"?geo.geometry.coordinates:[geo.geometry.coordinates];
    var old=before.geometry.type==="MultiPolygon"?before.geometry.coordinates:[before.geometry.coordinates];
    var inside=function(p,r){return turf.booleanPointInPolygon(turf.point(p),turf.polygon([r]),{ignoreBoundary:true});};
    var signed=function(r){var a=r[0],sum=0;for(var i=1;i<r.length-1;i++)sum+=(r[i][0]-a[0])*(r[i+1][1]-a[1])-(r[i][1]-a[1])*(r[i+1][0]-a[0]);return sum;};
    for(var p=0;p<polys.length;p++){
      var rings=polys[p];
      if(rings.some(function(r,i){var prev=Math.sign(signed(old[p][i]));return prev&&Math.sign(signed(r))!==prev;}))return false;
      for(var h=1;h<rings.length;h++){
        if(!rings[h].slice(0,-1).some(function(v){return inside(v,rings[0]);}))return false;
        for(var k=1;k<rings.length;k++){
          if(k!==h&&inside(rings[h][0],rings[k])&&!inside(old[p][h][0],old[p][k]))return false;
        }
      }
      for(var q=0;q<polys.length;q++){
        if(q!==p&&turf.booleanPointInPolygon(turf.point(rings[0][0]),turf.polygon(polys[q]),{ignoreBoundary:true})&&
           !turf.booleanPointInPolygon(turf.point(old[p][0][0]),turf.polygon(old[q]),{ignoreBoundary:true}))return false;
      }
    }
    return true;
  }
  function previewCompactArea(ed,m2){
    if(!isCompactEdit())return;
    ed.previewArea=m2;
    if(ed.previewPending)return;
    ed.previewPending=true;
    requestAnimationFrame(function(){
      ed.previewPending=false;
      if(editing!==ed)return;
      var areas=shapes.map(function(s){return s===ed.obj?{...s,m2:ed.previewArea}:s;});
      document.getElementById("totalNum").textContent=fmt(convert(plotArea(areas).net));
      var row=document.querySelector(".shape.editing .area");
      if(row)row.textContent=labelText(ed.previewArea);
    });
  }

  function startEdit(obj,kind){
    if(drawing){ toast("Finish drawing first."); return; }
    if(editing){ if(editing.obj===obj){ commitEdit(); return; } commitEdit(); if(editing) return; }
    selectLayer(obj.layer,true);
    editing={obj:obj,kind:kind,layer:obj.layer,snapshot:serialize(),handles:[],mids:[],kinked:false};
    editing.compactCapable=kind==="area"&&!!obj.layer.feature?.properties?.plotAuto&&
      collectRings(obj.layer.getLatLngs(),[]).some(function(r){return ringSize(r,true)>8;});
    editing.allPoints=false; editing.pins=new Map();
    if(obj.automaticLawn) editing.contacts=originalEditContacts(obj.layer.toGeoJSON(false));
    syncEditControls();
    editing.layer.setStyle({dashArray:"5,5",weight:3});
    buildHandles();
    document.addEventListener("keydown",onEditKey);
    map.on("click",mapCommit);
    toast(isCompactEdit()?"Drag a pin to move that edge. Enter or click away to finish.":"Drag the pins \u00b7 right-click a pin to delete it \u00b7 Enter or click away to finish");
    render();
  }

  function clearHandles(){
    if(!editing) return;
    editing.handles.forEach(function(h){ if(h.cancelVertexDrag)h.cancelVertexDrag(); map.removeLayer(h); });
    editing.mids.forEach(function(h){ map.removeLayer(h); });
    editing.handles=[]; editing.mids=[];
  }

  function refreshEditLayer(knownValid){
    var ly=editing.layer;
    ly.setLatLngs(ly.getLatLngs());
    if(editing.kind==="area"){
      disjointLawnBatch.delete(editing.obj);
      var geo=ly.toGeoJSON(false);
      var kinked=knownValid?false:editCrosses(geo);
      if(kinked!==!!editing.kinked){
        editing.kinked=kinked;
        if(kinked){
          ly.setStyle({color:getCss("--sub"),fillColor:getCss("--sub"),dashArray:"5,5",weight:3});
          toast("\u26a0 Shape crosses itself \u2014 it won\u2019t save like this. Move that pin back.");
        } else {
          var st=areaStyle(ly.feature?.properties); st.dashArray="5,5"; st.weight=3; ly.setStyle(st);
          toast("Fixed \u2014 shape is valid again.");
        }
      }
    }
    var tt=ly.getTooltip();
    if(tt){
      if(editing.kind==="area"){
        var m2=0; try{ m2=turf.area(geo); }catch(e){}
        ly.setTooltipContent(labelText(m2));
        previewCompactArea(editing,m2);
      } else {
        var m=0; try{ m=turf.length(ly.toGeoJSON(),{units:"kilometers"})*1000; }catch(e){}
        ly.setTooltipContent(lenText(m));
      }
      try{ tt.setLatLng(ly.getBounds().getCenter()); }catch(e){}
    }
  }

  function removeRing(target){
    function walk(arr){
      for(var i=0;i<arr.length;i++){
        if(arr[i]===target){ arr.splice(i,1); return true; }
        if(arr[i]&&arr[i].length&&!isLL(arr[i])&&walk(arr[i])) return true;
      }
      return false;
    }
    walk(editing.layer.getLatLngs());
  }

  function buildHandles(){
    clearHandles();
    var closed=editing.kind==="area";
    var rings=closed?collectRings(editing.layer.getLatLngs(),[]):[editing.layer.getLatLngs()];
    rings.forEach(function(ring,ri){
      var duplicate=closed&&ring.length>1&&ring[0].equals(ring[ring.length-1],0);
      var compact=isCompactEdit(), pins=compact?ringPins(ring,ri,closed):null;
      ring.forEach(function(ll,i){
        if(duplicate&&i===ring.length-1||compact&&!pins.includes(i))return;
        var h=L.marker(ll,{icon:vIcon,zIndexOffset:1200});
        h.on("add",function(){
          var el=h.getElement(),active=null,wasPanning=false;
          el.style.touchAction="none";
          function place(point,cancel){
            if(compact){
              var ly=editing.layer, rr=collectRings(ly.getLatLngs(),[])[ri], prior=rr.slice();
              var dy=point.lat-active.start.lat,dx=point.lng-active.start.lng;
              for(var j=0;j<active.weight.length;j++){
                var w=active.weight[j],original=active.ring[j];
                rr[j]=cancel||!w?original:j===i?point:L.latLng(original.lat+dy*w,original.lng+dx*w);
              }
              if(duplicate)rr[rr.length-1]=rr[0];
              ly.setLatLngs(ly.getLatLngs());
              if(!cancel&&!compactTopologyOK(ly.toGeoJSON(false),active.geo)){
                rr=collectRings(ly.getLatLngs(),[])[ri];
                for(j=0;j<prior.length;j++)rr[j]=prior[j];
                ly.setLatLngs(ly.getLatLngs());
                if(!active.blocked)toast("That would cross or collapse an outline. Kept the last valid position.");
                active.blocked=true;
                return;
              }
              active.blocked=false; h.setLatLng(point); refreshEditLayer(true); return;
            }
            // setLatLngs replaces ring arrays: always resolve the current ring.
            var current=closed?collectRings(editing.layer.getLatLngs(),[])[ri]:editing.layer.getLatLngs();
            current[i]=point;
            if(duplicate&&i===0)current[current.length-1]=L.latLng(point.lat,point.lng);
            h.setLatLng(point);refreshEditLayer();
          }
          function finish(ev,cancel){
            if(!active||ev&&ev.pointerId!==active.id)return;
            if(ev){ev.preventDefault();ev.stopPropagation();}
            var id=active.id;
            if(!compact||active.moved||ev&&Math.hypot(ev.clientX-active.x,ev.clientY-active.y)>=2)
              place(cancel?active.start:ev?map.mouseEventToLatLng(ev):h.getLatLng(),cancel);
            active=null;
            if(el.hasPointerCapture(id))el.releasePointerCapture(id);
            if(wasPanning)map.dragging.enable();
            if(ev)buildHandles();
          }
          h.cancelVertexDrag=function(){if(active)finish(null,true);};
          h.finishVertexDrag=function(){if(active)finish(null,false);};
          el.addEventListener("pointerdown",function(ev){
            if(active||ev.button!==0||!ev.isPrimary)return;
            ev.preventDefault();ev.stopPropagation();
            active={id:ev.pointerId,start:L.latLng(h.getLatLng().lat,h.getLatLng().lng),x:ev.clientX,y:ev.clientY};
            if(compact){
              var rr=collectRings(editing.layer.getLatLngs(),[])[ri];
              active.ring=rr.slice();
              active.geo=editing.layer.toGeoJSON(false);
              active.weight=PlotEditHandles.weights(projectedEditPoints(rr,ringSize(rr,true)),pins,i);
            }
            wasPanning=map.dragging.enabled();map.dragging.disable();
            el.setPointerCapture(ev.pointerId);
          });
          el.addEventListener("pointermove",function(ev){
            if(!active||ev.pointerId!==active.id)return;
            ev.preventDefault();ev.stopPropagation();
            if(compact&&!active.moved&&Math.hypot(ev.clientX-active.x,ev.clientY-active.y)<2)return;
            active.moved=true; place(map.mouseEventToLatLng(ev));
          });
          el.addEventListener("pointerup",function(ev){finish(ev,false);});
          el.addEventListener("pointercancel",function(ev){finish(ev,true);});
          el.addEventListener("lostpointercapture",function(){if(active)finish(null,true);});
          el.addEventListener("click",function(ev){ev.preventDefault();ev.stopPropagation();});
        });
        h.on("contextmenu",function(ev){
          if(ev.originalEvent) ev.originalEvent.preventDefault();
          if(compact){
            if(pins.length>3){editing.pins.set(ri,pins.filter(function(pin){return pin!==i;}));buildHandles();}
            else toast("Keep at least three pins on this outline.");
            return;
          }
          var min=closed?3:2;
          if(ring.length>min){
            ring.splice(i,1); editing.pins.clear(); refreshEditLayer(); buildHandles();
          } else if(closed&&ri>0){
            removeRing(ring); editing.pins.clear(); refreshEditLayer(); buildHandles();
            toast("Hole removed.");
          } else {
            toast(closed?"A shape needs at least 3 points.":"A line needs at least 2 points.");
          }
        });
        h.addTo(map);
        editing.handles.push(h);
      });
    });
  }

  function endEditSession(){
    if(!editing) return;
    clearHandles();
    if(editing.kind==="area"){
      editing.layer.setStyle(areaStyle(editing.layer.feature?.properties));
    } else {
      editing.layer.setStyle(lineStyle(editing.layer.feature?.properties));
    }
    document.removeEventListener("keydown",onEditKey);
    map.off("click",mapCommit);
    editing=null;
    syncEditControls();
    queueMicrotask(applyMeasuredLawn);
  }

  function commitEdit(){
    if(!editing) return;
    var ed=editing;
    ed.handles.forEach(function(h){if(h.finishVertexDrag)h.finishVertexDrag();});
    if(ed.kind==="area"){
      var geo=null,m2=0;
      try{ geo=ed.layer.toGeoJSON(false); }catch(e){}
      var kinked=geo&&editCrosses(geo);
      if(kinked){ toast("Can\u2019t save \u2014 the shape crosses itself. Move the red pin back, or press Esc to undo the edit."); return; }
      try{ m2=turf.area(geo); }catch(e){ m2=0; }
      if(!m2||m2<0.5){ toast("Shape collapsed to nothing \u2014 press Esc to revert, or delete it from the list."); return; }
      ed.obj.m2=m2;
    } else {
      var m=0; try{ m=turf.length(ed.layer.toGeoJSON(),{units:"kilometers"})*1000; }catch(e){ m=0; }
      ed.obj.m=m;
    }
    endEditSession();
    if(serialize()!==ed.snapshot){
      undoStack.push(ed.snapshot);
      if(undoStack.length>25) undoStack.shift();
      toast("Edits saved.");
    }
    render();
  }

  function cancelEdit(){
    if(!editing) return;
    var snap=editing.snapshot;
    endEditSession();
    try{ restoreFrom(JSON.parse(snap)); }catch(e){}
    render();
    toast("Edit reverted.");
  }

  function mapCommit(e){ if(!addCompactPin(e?.latlng))commitEdit(); }
  function onEditKey(e){
    if(e.target&&(e.target.tagName==="INPUT"||e.target.tagName==="TEXTAREA"||e.target.tagName==="SELECT")) return;
    if(e.key==="Enter"){ e.preventDefault(); commitEdit(); }
    else if(e.key==="Escape"){ e.preventDefault(); cancelEdit(); }
  }

  // ---- carve engine: cut is geometrically subtracted from every lawn shape it overlaps ----
  // Subtract from the stored lawn shapes here so both the outline and the measured total reflect the cut.
  function carve(cutGeo){
    if(!shapes.length){ toast("Nothing to cut yet \u2014 trace a lawn area first."); return; }
    pushUndo();
    var carved=0, touched=0;
    shapes.slice().forEach(function(s){
      var sGeo=s.layer.toGeoJSON(s.automaticLawn?9:undefined);
      var hit=null;
      try{ hit=turf.intersect(sGeo,cutGeo); }catch(e1){ hit=null; }
      if(!hit) return;
      touched++;
      var diff=null;
      try{ diff=turf.difference(sGeo,cutGeo); }catch(e2){ diff=null; }
      group.removeLayer(s.layer);
      shapes.splice(shapes.indexOf(s),1);
      if(!diff){ carved+=s.m2; return; }            // cut swallowed the whole shape
      var remaining=0;
      var pieces=(diff.geometry.type==="MultiPolygon")
        ? diff.geometry.coordinates.map(function(c){ return turf.polygon(c); })
        : [diff];                                    // cut split the shape -> one row per piece
      pieces.forEach(function(p){
        p.properties={...sGeo.properties};
        var piece=addShapeFromGeoJSON(p);
        if(piece) remaining+=piece.m2;
      });
      carved+=Math.max(s.m2-remaining,0);
    });
    if(!touched){
      undoStack.pop();
      toast("That cut didn't overlap any lawn shape \u2014 nothing changed.");
      return;
    }
    render();
    toast("\u2212 "+labelText(carved)+" carved from "+touched+(touched>1?" shapes":" shape"));
  }

  function removeShape(id){
    for(var i=0;i<shapes.length;i++){
      if(shapes[i].id===id){
        if(editing&&editing.obj===shapes[i]) endEditSession();
        pushUndo(); group.removeLayer(shapes[i].layer); shapes.splice(i,1); break;
      }
    }
    render();
  }
  function removeLine(id){
    for(var i=0;i<lines.length;i++){
      if(lines[i].id===id){
        if(editing&&editing.obj===lines[i]) endEditSession();
        pushUndo(); lineGroup.removeLayer(lines[i].layer); lines.splice(i,1); break;
      }
    }
    render();
  }

  // ---- render ----
  function clearInference(){
    if(inferredLayer) map.removeLayer(inferredLayer);
    document.querySelectorAll("#shapes .inferred").forEach(row=>row.remove());
    inferredLayer=null;
    inferredShapes=null;
    inferredControl.hidden=true;
    showInferred.checked=false;
  }

  var confirmedZero=false, selectedLayer;
  const selectedColorWrap=document.getElementById("selectedColorWrap");
  const selectedColor=document.getElementById("selectedShapeColor");
  function updateSelectedPicker(){
    const area=shapes.find(s=>s.layer===selectedLayer);
    const line=area?null:lines.find(l=>l.layer===selectedLayer);
    selectedColorWrap.hidden=!area&&!line;
    if(area||line)selectedColor.value=(area?areaStyle:lineStyle)(selectedLayer.feature?.properties).color;
  }
  selectedColor.addEventListener("change",()=>{
    if(selectedColorWrap.hidden||!selectedLayer)return;
    pushUndo();
    if(!selectedLayer.feature)selectedLayer.feature=selectedLayer.toGeoJSON(false);
    const props=selectedLayer.feature.properties ||= {};
    props.plotColor=selectedColor.value;
    selectedLayer.setStyle({color:props.plotColor,fillColor:props.plotColor});
    render();
  });
  function selectLayer(layer,reveal){
    selectedLayer?.getElement()?.classList.remove("picked-outline");
    selectedLayer?.getTooltip()?.getElement()?.classList.remove("selected-piece-label");
    selectedLayer=layer;
    layer.getElement()?.classList.add("picked-outline");
    layer.getTooltip()?.getElement()?.classList.add("selected-piece-label");
    const list=document.getElementById("shapes");
    list.querySelector(".picked")?.classList.remove("picked");
    if(reveal)groupControls.get(shapeGroup(layer.feature?.properties))?.(true);
    updateSelectedPicker();
    const row=list.querySelector('[data-layer="'+L.stamp(layer)+'"]');
    row?.classList.add("picked");
    if(reveal)row?.scrollIntoView({block:"nearest"});
  }
  // Only in-memory, untouched pieces from the same class mask are known to be disjoint.
  // Restored and manually edited outlines use geometric overlap deduction.
  var disjointLawnBatch=new WeakMap(), preparedLawnAreas=new WeakMap();
  function plotArea(items){
    const sum=items.reduce((total,shape)=>total+shape.m2,0);
    var net=sum;
    const batch=items.length && disjointLawnBatch.get(items[0]);
    if(items.length>1 && !(batch && items.every(s=>disjointLawnBatch.get(s)===batch))){
      try{
        // Turf accepts a MultiPolygon as an operand. Dissolve all overlaps in one sweep.
        const polygons=[];
        for(const s of items){
          const g=s.layer.toGeoJSON(s.automaticLawn?9:undefined).geometry;
          if(g.type==="Polygon") polygons.push(g.coordinates);
          else for(const polygon of g.coordinates) polygons.push(polygon);
        }
        const first=turf.polygon(polygons.pop());
        const u=polygons.length?turf.union(first,turf.multiPolygon(polygons)):first;
        var ua=turf.area(u);
        if(ua<sum-0.5){ net=ua; }     // overlapping lawn shapes only count once
      }catch(eU){ /* fall back to plain sum */ }
    }
    return {sum,net};
  }

  function render(){
    if(inferredShapes && inferredShapes.some(item=>!shapes.includes(item.shape)||item.shape.m2!==item.area)) clearInference();
    var estimated=shapes.find(function(shape){ return shape.automaticLawn; });
    if(estimated&&(!lawnStatus.textContent||lawnStatus.textContent.startsWith("Estimated from aerial imagery."))){
      var properties=estimated.layer.feature?.properties||{};
      lawnStatus.textContent="Estimated from aerial imagery."+
        (properties.withoutParcel?" Parcel boundary unavailable.":"")+
        (properties.partial?" Some areas could not be measured.":"");
    } else if(lawnStatus.textContent.startsWith("Estimated from aerial imagery.")){
      lawnStatus.textContent="";
    }
    const {sum,net}=plotArea(shapes);
    const source=estimated?.layer.feature?.properties||{};
    const mixed=estimated && shapes.some(shape=>!shape.automaticLawn);
    let origin=estimated?(source.plotAuto?"PlotAuto estimate":source.infrared?"Infrared estimate":"Aerial estimate"):"Manually traced";
    if(mixed) origin+=" + manual areas";
    if(!mixed && source.infrared && source.originalCount===shapes.length && Math.abs(source.originalArea-sum)<0.05)
      origin+=" · "+source.inferredPercent+"% inferred";
    if(!mixed && source.viewsCompared) origin+=" · "+source.viewsCompared+" timed views compared";
    if(!mixed && source.lidarYear) origin+=" · 3DEP catalog "+source.lidarYear;
    document.getElementById("areaSource").textContent=shapes.length?origin:"";
    var overlap=sum-net;

    const headlineArea=net;
    const crownReadout=document.getElementById("crownReadout");
    const hasPlotAuto=shapes.some(item=>item.layer.feature?.properties?.plotAuto);
    crownReadout.hidden=!hasPlotAuto;
    if(hasPlotAuto){
      const withoutCrowns=shapes.filter(item=>!item.layer.feature?.properties?.plotAutoCrown);
      const without=withoutCrowns.length===shapes.length?net:plotArea(withoutCrowns).net;
      const visibleFt=Math.round(without*M2_TO_FT2);
      const crownFt=Math.max(0,Math.round(net*M2_TO_FT2)-visibleFt);
      crownReadout.dataset.without=String(visibleFt);
      crownReadout.dataset.withCrowns=String(visibleFt+crownFt);

      document.getElementById("visibleAreaValue").textContent=labelText(without);
      // Keep the two displayed components adding to the combined total after unit rounding.
      const precision=unit==="ac"?1000:1;
      const displayedCrowns=Math.max(0,Math.round(convert(net)*precision)-Math.round(convert(without)*precision))/precision;
      document.getElementById("crownAreaValue").textContent=fmt(displayedCrowns)+" "+unitLabel();
    }
    document.querySelector(".readout .cap").textContent=hasPlotAuto?"Combined lawn + tree crowns":source.infrared?"Estimated vegetation area":"Total lawn area";
    document.getElementById("totalNum").dataset.lawnSqft = shapes.length && headlineArea > 0 ? String(headlineArea * M2_TO_FT2) : "";
    document.getElementById("totalNum").textContent=shapes.length||confirmedZero?fmt(convert(headlineArea)):"—";
    document.getElementById("totalUnit").innerHTML=unitLabel();
    document.querySelector(".readout").classList.toggle("has-result",!!shapes.length||confirmedZero);
    document.getElementById("resultIdle").hidden=!!shapes.length||confirmedZero;
    document.getElementById("editPrimary").hidden=!shapes.some(s=>!s.layer.feature?.properties?.plotAutoCrown);
    document.getElementById("editPrimary").disabled=!!editing||drawing;

    var alt=document.getElementById("alt");
    if(shapes.length===0){
      alt.textContent="";
    } else {
      var txt="<b>"+shapes.length+"</b> lawn "+(shapes.length===1?"shape":"shapes");
      if(overlap>0.5) txt+="  \u00b7  overlap deducted: <b>"+labelText(overlap)+"</b>";
      alt.innerHTML=txt;
    }

    shapes.forEach(function(s){ if(s.layer.getTooltip()) s.layer.setTooltipContent(labelText(s.m2)); });
    lines.forEach(function(l){ if(l.layer.getTooltip()) l.layer.setTooltipContent(lenText(l.m)); });

    var lr=document.getElementById("lineread");
    if(lines.length){
      var tot=0; lines.forEach(function(l){ tot+=l.m; });
      document.getElementById("lineTotal").innerHTML="<b>"+lenText(tot)+"</b> &middot; "+lines.length+(lines.length>1?" lines":" line");
      lr.classList.add("on");
    } else { lr.classList.remove("on"); }

    var list=document.getElementById("shapes");
    list.innerHTML="";
    groupControls.clear();
    updateSelectedPicker();
    function buildRow(obj,kind,idx,parent=list){
      var row=document.createElement("div");
      var isArea=kind==="area";
      row.className="shape "+(isArea?(obj.layer.feature?.properties?.plotAutoCrown?"crown":"add"):"line")+(editing&&editing.obj===obj?" editing":"");
      const props=obj.layer.feature?.properties;
      const key=isArea?shapeGroup(props):null;
      if(validColor(props?.plotColor)||key)row.style.setProperty("--shape-color",props?.plotColor||groupColor(key));
      row.dataset.layer=L.stamp(obj.layer);
      row.classList.toggle("picked",obj.layer===selectedLayer);
      row.innerHTML='<span class="tag">'+(isArea?(obj.layer.feature?.properties?.plotAutoCrown?"Tree crown":"Lawn"):"Line")+'</span>'+
                    '<span class="area" title="Click to zoom to it">'+
                    (isArea?labelText(obj.m2):lenText(obj.m))+'</span>';
      row.querySelector(".area").addEventListener("click",function(){
        selectLayer(obj.layer,false);
        try{ map.fitBounds(obj.layer.getBounds().pad(0.35)); }catch(e){}
      });
      row.addEventListener("mouseenter",function(){
        if(editing&&editing.obj===obj) return;
        obj.layer.setStyle(isArea?(plainOutlines?{weight:4}:{weight:4,fillOpacity:.32}):{weight:5});
      });
      row.addEventListener("mouseleave",function(){
        if(editing&&editing.obj===obj) return;
        if(isArea) obj.layer.setStyle(areaStyle(obj.layer.feature?.properties));
        else obj.layer.setStyle(lineStyle(obj.layer.feature?.properties));
      });
      var ed=document.createElement("button");
      ed.className="editbtn"; ed.type="button";
      ed.title=editing&&editing.obj===obj?"Finish editing":"Edit points";
      ed.setAttribute("aria-label","Edit "+(isArea?"shape ":"line ")+(idx+1));
      ed.textContent="\u270e";
      ed.addEventListener("click",function(){
        if(editing&&editing.obj===obj){ commitEdit(); } else { startEdit(obj,kind); }
      });
      row.appendChild(ed);
      var del=document.createElement("button");
      del.className="del"; del.type="button"; del.title="Delete";
      del.setAttribute("aria-label","Delete "+(isArea?"shape ":"line ")+(idx+1)); del.textContent="\u2715";
      del.addEventListener("click",function(){ isArea?removeShape(obj.id):removeLine(obj.id); });
      row.appendChild(del);
      parent.appendChild(row);
    }
    const members={lawn:[],crown:[],regular:[]},manual=[];
    shapes.forEach((obj,idx)=>(members[shapeGroup(obj.layer.feature?.properties)]||manual).push({obj,idx}));
    for(const [key,entries] of Object.entries(members)){
      if(!entries.length)continue;
      const header=document.createElement("div"), toggle=document.createElement("button");
      const body=document.createElement("div"), picker=document.createElement("input");
      header.className="shape-group";
      header.style.setProperty("--shape-color",groupColor(key));
      toggle.className="shape-group-toggle";
      toggle.type="button";
      body.id="shape-group-"+key;
      body.className="shape-children";
      toggle.setAttribute("aria-controls",body.id);
      const total=entries.reduce((area,{obj})=>area+obj.m2,0);
      toggle.textContent=groupNames[key]+" ("+entries.length+") · "+labelText(total);
      function expand(open){
        toggle.setAttribute("aria-expanded",String(open));
        body.hidden=!open;
        if(open){
          expandedGroups.add(key);
          if(!body.hasChildNodes()){
            const fragment=document.createDocumentFragment();
            entries.forEach(({obj,idx})=>buildRow(obj,"area",idx,fragment));
            body.appendChild(fragment);
          }
        }else{
          expandedGroups.delete(key);
          body.replaceChildren();
        }
      }
      groupControls.set(key,expand);
      toggle.addEventListener("click",()=>expand(body.hidden));
      picker.type="color";
      picker.title=groupNames[key]+" group color";
      picker.setAttribute("aria-label",picker.title);
      picker.value=groupColor(key);
      picker.addEventListener("change",()=>{
        pushUndo();
        groupColors[key]=picker.value;
        savePalette();
        for(const {obj} of entries){
          delete obj.layer.feature.properties.plotColor;
          obj.layer.setStyle({color:picker.value,fillColor:picker.value});
        }
        render();
      });
      header.append(toggle,picker);
      list.append(header,body);
      expand(expandedGroups.has(key));
    }
    manual.forEach(({obj,idx})=>buildRow(obj,"area",idx));
    if(showInferred.checked && inferredLayer){
      inferredLayer.eachLayer(function(patch){
        var row=document.createElement("button");
        row.type="button";
        row.className="shape inferred";
        row.dataset.layer=L.stamp(patch);
        row.classList.toggle("picked",patch===selectedLayer);
        row.title="Zoom to inferred patch";
        row.innerHTML='<span class="tag">Inferred</span><span class="area">'+
          labelText(turf.area(patch.feature))+'</span>';
        row.addEventListener("click",()=>{selectLayer(patch,false);map.fitBounds(patch.getBounds().pad(.35),{maxZoom:21});});
        list.appendChild(row);
      });
    }
    lines.forEach(function(l,idx){ buildRow(l,"line",idx); });

    var any=shapes.length>0||lines.length>0;
    document.getElementById("emptyNote").hidden=any;
    document.getElementById("clear").hidden=!any;

  }

  // ---- toggles ----
  function setMode(m){
    mode=m;
    document.querySelectorAll(".seg.mode button").forEach(function(b){
      b.setAttribute("aria-pressed",b.getAttribute("data-mode")===m?"true":"false");
    });
    if(drawing){ setDrawingUI(true); redrawTemp(); }
  }
  document.querySelectorAll(".seg.mode button").forEach(function(btn){
    btn.addEventListener("click",function(){ setMode(btn.getAttribute("data-mode")); });
  });

  var UNIT_KEY="plot-unit";
  function setUnit(u){
    if(u!=="ft2"&&u!=="m2"&&u!=="ac") return;
    unit=u;
    document.querySelectorAll(".seg.units button").forEach(function(b){
      b.setAttribute("aria-pressed",b.getAttribute("data-unit")===u?"true":"false");
    });
    try{ localStorage.setItem(UNIT_KEY,u); }catch(e){}
    render();
  }
  document.querySelectorAll(".seg.units button").forEach(function(btn){
    btn.addEventListener("click",function(){ setUnit(btn.getAttribute("data-unit")); });
  });
  function cycleUnit(){
    setUnit(unit==="ft2"?"m2":unit==="m2"?"ac":"ft2");
    toast("Units: "+(unit==="ac"?"acres":unitLabel()));
  }

  // panel fold
  var foldBtn=document.getElementById("fold");
  foldBtn.addEventListener("click",function(){
    var p=document.querySelector(".panel");
    var folded=p.classList.toggle("folded");
    foldBtn.textContent=folded?"+":"\u2212";
    foldBtn.title=folded?"Expand panel":"Collapse panel";
    foldBtn.setAttribute("aria-label",foldBtn.title);
  });

  // click the big number to copy it
  var totalEl=document.querySelector(".readout .total");
  totalEl.title="Click to copy";
  totalEl.addEventListener("click",function(){
    if(!shapes.length && !confirmedZero)return;
    var txt=document.getElementById("totalNum").textContent+" "+unitLabel();
    function ok(){ toast("Copied: "+txt); }
    function fallback(){
      var ta=document.createElement("textarea");
      ta.value=txt; ta.style.position="fixed"; ta.style.opacity="0";
      document.body.appendChild(ta); ta.select();
      try{ document.execCommand("copy"); ok(); }catch(e){ toast("Couldn't copy \u2014 select it manually."); }
      document.body.removeChild(ta);
    }
    if(navigator.clipboard&&navigator.clipboard.writeText){
      navigator.clipboard.writeText(txt).then(ok,fallback);
    } else fallback();
  });

  // hide area labels when zoomed out far enough that they pile up
  function syncLabels(){ map.getContainer().classList.toggle("labels-off",map.getZoom()<16); }
  map.on("zoomend",syncLabels);
  syncLabels();

  // keyboard shortcuts when idle: A trace lawn, S trace cut, L line, U cycle units
  document.addEventListener("keydown",function(e){
    if(e.ctrlKey||e.metaKey||e.altKey) return;
    if(drawing||editing||dropping) return;
    var t=e.target;
    if(t&&(t.tagName==="INPUT"||t.tagName==="TEXTAREA"||t.tagName==="SELECT")) return;
    var k=e.key.toLowerCase();
    if(k==="a"){ setMode("add"); startDraw("area"); }
    else if(k==="s"){ setMode("sub"); startDraw("area"); }
    else if(k==="l"){ startDraw("line"); }
    else if(k==="u"){ cycleUnit(); }
  });

  document.getElementById("draw").addEventListener("click",function(){
    if(drawing&&drawKind==="area"){finishDraw();return;}
    setMode("add");startDraw("area");
  });
  document.getElementById("cutLawn").addEventListener("click",function(){
    if(drawing&&drawKind==="area"&&mode==="sub"){finishDraw();return;}
    if(drawing){toast("Finish the current drawing first.");return;}
    setMode("sub");startDraw("area");
  });
  document.getElementById("editPrimary").addEventListener("click",function(){
    const turfShapes=shapes.filter(s=>!s.layer.feature?.properties?.plotAutoCrown);
    const selected=turfShapes.find(s=>s.layer===selectedLayer)||turfShapes.reduce((best,s)=>!best||s.m2>best.m2?s:best,null);
    if(selected){startEdit(selected,"area");
      document.getElementById("editActionBar").scrollIntoView({block:"nearest"});}
  });
  document.getElementById("finishShapeEdit").addEventListener("click",commitEdit);
  document.getElementById("cancelShapeEdit").addEventListener("click",cancelEdit);
  document.getElementById("drawLine").addEventListener("click",function(){ if(drawing&&drawKind==="line")finishDraw();else startDraw("line"); });
  document.getElementById("clear").addEventListener("click",function(){
    cancelLawnMeasurement();
    lawnStatus.textContent="";
    if(editing) endEditSession();
    pushUndo();
    shapes.slice().forEach(function(s){ group.removeLayer(s.layer); });
    lines.slice().forEach(function(l){ lineGroup.removeLayer(l.layer); });
    confirmedZero=false;shapes=[]; lines=[];
    render(); toast("Cleared. Ctrl+Z brings it back if that was a mistake.");
  });

  var pinBtn=document.getElementById("pinToggle");
  var dropBtn=document.getElementById("dropPin");
  var dropping=false;

  /* Leaflet discards a click if the pointer slides even a couple of pixels
     between press and release, which on a trackpad turns dropping a pin into
     two or three tries. While the drop tool is armed we watch the press and
     release ourselves and allow a little slide. A real pan moves much further
     than this, so it still reads as a pan and leaves the tool armed. */
  var DROP_SLOP=12, dropDown=null;
  function onDropDown(ev){
    if(!dropping) return;
    if(ev.button!=null && ev.button!==0) return;      // left button / touch only
    if(!map.getContainer().contains(ev.target)) return;  // ignore the panel
    dropDown={x:ev.clientX,y:ev.clientY};
  }
  function onDropUp(ev){
    if(!dropping||!dropDown) return;
    var dx=ev.clientX-dropDown.x, dy=ev.clientY-dropDown.y;
    dropDown=null;
    if(Math.sqrt(dx*dx+dy*dy)>DROP_SLOP) return;  // that was a pan, not a click
    onDropClick({latlng:map.mouseEventToLatLng(ev)});
  }

  function startDrop(){
    if(drawing){ toast("Finish the current shape first."); return; }
    if(editing){ commitEdit(); if(editing) return; }
    dropping=true;
    dropBtn.classList.add("active");
    dropBtn.title="Click anywhere on the map";
    dropBtn.textContent="Cancel pin";
    map.getContainer().classList.add("drawing");   // crosshair cursor
    document.addEventListener("pointerdown",onDropDown,true);
    document.addEventListener("pointerup",onDropUp,true);
    toast("Click anywhere on the map to drop the pin there.");
  }
  function cancelDrop(){
    dropping=false; dropDown=null;
    dropBtn.classList.remove("active");
    dropBtn.title="Click map to place pin";
    dropBtn.textContent="Drop a pin";
    map.getContainer().classList.remove("drawing");
    document.removeEventListener("pointerdown",onDropDown,true);
    document.removeEventListener("pointerup",onDropUp,true);
  }
  function onDropClick(e){
    if(!dropping) return;
    cancelDrop();
    var lat=e.latlng.lat, lng=e.latlng.lng;
    // place immediately, label while we fetch the address
    if(!showPin){
      showPin=true;
      pinBtn.setAttribute("aria-checked","true");
    }
    placePin(lat,lng);
    searchEpoch++;
    if(addressMarker)addressMarker.setTooltipContent("Dropped pin");
    document.getElementById("addr").value="";
    addressEdited=false;
  }

  dropBtn.addEventListener("click",function(){
    if(dropping){ cancelDrop(); } else { startDrop(); }
  });
  map.on("click",function(e){
    if(dropping){ L.DomEvent.stopPropagation(e); onDropClick(e); }
  });
  document.addEventListener("keydown",function(e){
    if(dropping&&e.key==="Escape"){ cancelDrop(); }
  });

  pinBtn.addEventListener("click",function(){
    showPin=!showPin;
    pinBtn.setAttribute("aria-checked",showPin?"true":"false");
    if(addressMarker){
      if(showPin) addressMarker.addTo(map);
      else map.removeLayer(addressMarker);
    } else if(showPin){
      toast("Search an address and the pin will drop on it.");
    }

  });

  // Public cadastral feeds are keyed to Census state/county boundaries.
  // These routing shapes are never used as property outlines.
  const parcelFeeds=Array.isArray(window.MowprintParcelFeeds)?window.MowprintParcelFeeds:[];
  const parcelCoverage=document.getElementById('parcelSources');
  const listedSources=new Set();
  for(const p of parcelFeeds){
    if(p.directory&&listedSources.has(p.source))continue;
    listedSources.add(p.source);
    const li=document.createElement('li'),a=document.createElement('a');
    a.href=p.source;a.target='_blank';a.rel='noopener';
    a.textContent=p.directory?'Florida county parcel directory (availability varies)':p.area+' — '+p.name;li.append(a);parcelCoverage.append(li);
  }
  function parcelProviders(lng,lat){
    if(window.PlotParcelRouting)return window.PlotParcelRouting.providers(parcelFeeds,turf,lng,lat);
    const pt=turf.point([lng,lat]);
    return parcelFeeds.filter(p=>{
      const b=p.bounds;
      return lng>=b[0] && lat>=b[1] && lng<=b[2] && lat<=b[3]
        && turf.booleanPointInPolygon(pt,p.boundary);
    });
  }
  async function parcelFeatures(provider,geometry,geometryType,limit,signal){
    const p=new URLSearchParams({f:'geojson',where:'1=1',geometry,geometryType,
      inSR:'4326',outSR:'4326',spatialRel:'esriSpatialRelIntersects',
      outFields:provider.id,returnGeometry:'true',resultRecordCount:String(limit),
      maxAllowableOffset:'0.000002'});
    const r=await fetch(provider.url+'/query?'+p,{signal,referrerPolicy:'no-referrer'});
    if(!r.ok)throw new Error('Parcel service unavailable');
    const reader=r.body.getReader(),v=new TextDecoder();
    let text='',bytes=0;
    try{
      while(true){
        const {done,value}=await reader.read();if(done)break;
        bytes+=value.byteLength;
        if(bytes>1_200_000)throw new Error('Parcel response too large');
        text+=v.decode(value,{stream:true});
      }
      text+=v.decode();
    }finally{await reader.cancel().catch(()=>{});}
    const json=JSON.parse(text);
    if(json.error||!Array.isArray(json.features))throw new Error('Parcel data unavailable');
    const seen=new Set();
    const features=json.features.slice(0,limit).filter(f=>{
      if(!['Polygon','MultiPolygon'].includes(f?.geometry?.type))return false;
      const same=JSON.stringify(f.geometry);
      if(seen.has(same))return false;
      seen.add(same);return true;
    }).map(f=>({type:'Feature',geometry:f.geometry,properties:{}}));
    return {features,truncated:json.features.length>=limit || json.exceededTransferLimit===true || json.properties?.exceededTransferLimit===true};
  }

  const PARCEL_MIN_ZOOM=17, parcelStatus=document.getElementById('parcelStatus');
  const parcelGroup=new L.FeatureGroup();
  let parcelsOn=false, parcelTimer=null, parcelRequest=null, lastParcelKey='';
  // Keep the last few complete views. Never use an envelope as the measurement scope.
  const parcelViews=new Map(), exactParcelScopes=new Map();
  function putParcelCache(cache,key,item,capacity){
    cache.delete(key); cache.set(key,item);
    if(cache.size>capacity)cache.delete(cache.keys().next().value);
  }
  function parcelStyle(){return {color:getCss('--parcel'),weight:1.15,opacity:.86,dashArray:'5,4',fill:false,interactive:false};}
  async function loadParcels(){
    if(!parcelsOn)return;
    const b=map.getBounds(), center=map.getCenter();
    if(map.getZoom()<PARCEL_MIN_ZOOM || b.getEast()-b.getWest()>.019 || b.getNorth()-b.getSouth()>.019){
      parcelGroup.clearLayers();lastParcelKey='';parcelStatus.textContent='Zoom in closer to show parcel lines.';return;
    }
    const provider=parcelProviders(center.lng,center.lat)[0];
    if(!provider){
      parcelGroup.clearLayers();lastParcelKey='';parcelStatus.textContent='No public parcel feed connected here.';return;
    }
    const box=[b.getWest(),b.getSouth(),b.getEast(),b.getNorth()].map(x=>x.toFixed(5)).join(',');
    const key=provider.url+'|'+box;
    if(key===lastParcelKey)return;
    function show(response){
      lastParcelKey=key;parcelGroup.clearLayers();
      if(response.features.length){
        L.geoJSON(response.features,{style:parcelStyle,interactive:false}).addTo(parcelGroup);
        parcelStatus.textContent=provider.area+' parcel data'+(response.truncated?' · Zoom in to see all outlines.':' · For reference only.');
      }else{parcelStatus.textContent='No mapped parcels in this view.';}
    }
    const bounds=box.split(',').map(Number);
    const cached=[...parcelViews.values()].reverse().find(item=>item.provider===provider && item.expires>Date.now()
      && (item.key===key || (!item.response.truncated && item.bounds[0]<=bounds[0] && item.bounds[1]<=bounds[1]
      && item.bounds[2]>=bounds[2] && item.bounds[3]>=bounds[3])));
    if(cached){show(cached.response);return;}
    parcelRequest?.abort();const req=new AbortController();parcelRequest=req;
    parcelGroup.clearLayers();parcelStatus.textContent='Loading '+provider.area+' parcel lines…';
    const time=setTimeout(()=>req.abort(),7800);
    try{
      const response=await parcelFeatures(provider,box,'esriGeometryEnvelope',160,req.signal);
      if(parcelRequest!==req||!parcelsOn)return;
      putParcelCache(parcelViews,key,{key,provider,bounds,response,expires:Date.now()+(response.features.length?90_000:20_000)},10);
      show(response);
    }catch{if(parcelRequest===req&&parcelsOn)parcelStatus.textContent='Parcel lines are temporarily unavailable here.';}
    finally{clearTimeout(time);if(parcelRequest===req)parcelRequest=null;}
  }
  function onParcelMove(){
    clearTimeout(parcelTimer);parcelRequest?.abort();parcelRequest=null;
    parcelTimer=setTimeout(loadParcels,420);
  }
  const parcelBtn=document.getElementById('parcelToggle');
  function setParcels(on){
    parcelsOn=on;parcelBtn.setAttribute('aria-checked',String(on));
    try{localStorage.setItem('plot-parcels-v2',on?'1':'0');}catch{}
    if(on){parcelGroup.addTo(map);map.on('moveend zoomend',onParcelMove);onParcelMove();}
    else{
      map.off('moveend zoomend',onParcelMove);clearTimeout(parcelTimer);
      parcelRequest?.abort();parcelRequest=null;parcelGroup.clearLayers();
      lastParcelKey='';parcelStatus.textContent='';map.removeLayer(parcelGroup);
    }
  }
  parcelBtn.addEventListener('click',()=>setParcels(!parcelsOn));

  // ---- Plain outlines toggle ----
  var plainBtn=document.getElementById("plainToggle");

  // Repaint what's already on the map. A shape mid-edit keeps its edit styling
  // so the toggle can't yank the outline out from under someone.
  function restyleAll(){
    shapes.forEach(function(sh){
      if(editing&&editing.layer===sh.layer) return;
      sh.layer.setStyle(areaStyle(sh.layer.feature?.properties));
    });
    lines.forEach(function(ln){
      if(editing&&editing.layer===ln.layer) return;
      ln.layer.setStyle(lineStyle(ln.layer.feature?.properties));
    });
  }

  function setPlain(on){
    plainOutlines=on;
    plainBtn.setAttribute("aria-checked",on?"true":"false");
    try{ localStorage.setItem("plot-plain-outlines-v1",on?"1":"0"); }catch(e){}
    restyleAll();
    if(drawing) redrawTemp();   // the in-progress preview switches over too
  }
  plainBtn.addEventListener("click",function(){ setPlain(!plainOutlines); });
  setPlain(plainOutlines);      // apply whatever was saved last time


  const methodStatus=document.getElementById('lawnMethod');

  function cancelLawnMeasurement(){
    if(methodStatus)methodStatus.textContent='';
    if(lawnRequest) lawnRequest.abort();
    if(lawnRequest||pendingLawn) lawnStatus.textContent="";
    lawnRequest=null;
    pendingLawn=null;
    lawnButton.disabled=false;
  }

  function removeAutomaticLawnShapes(){
    shapes=shapes.filter(function(shape){
      if(!shape.automaticLawn) return true;
      group.removeLayer(shape.layer);
      return false;
    });
  }

  function rasterLawnPieces(features,plotAuto=false){
    var pieces=[], partial=false;
    if(!Array.isArray(features)) return {pieces:pieces,partial:true};
    for(var feature of features){
      var geometry=feature?.geometry;
      var polygons=geometry?.type==="Polygon" ? [geometry.coordinates] :
        geometry?.type==="MultiPolygon" ? geometry.coordinates : null;
      if(!Array.isArray(polygons)){ partial=true; continue; }
      for(var rings of polygons){
        try{
          var properties={automaticLawn:true};
          if(plotAuto) Object.assign(properties,{plotAuto:true,plotAutoCrown:feature.properties?.plotAutoCrown===true});
          // PlotAuto parcel intersection already normalizes the output winding.
          var piece=turf.polygon(rings,properties);
          if(!plotAuto) piece=turf.rewind(piece);
          const m2=turf.area(piece);
          if(!Number.isFinite(m2) || m2<=0) throw new Error("Empty lawn outline");
          if(plotAuto && m2<0.5) continue;
          preparedLawnAreas.set(piece,m2);
          pieces.push(piece);
        }catch(error){ partial=true; }
      }
    }
    return {pieces:pieces,partial:partial};
  }

  async function infraredLawn(result){
    var image=new Image();
    image.src="data:image/png;base64,"+result.image;
    await image.decode();
    var width=image.naturalWidth, height=image.naturalHeight;
    var canvas=document.createElement("canvas");
    canvas.width=width; canvas.height=height;
    var ctx=canvas.getContext("2d");
    ctx.drawImage(image,0,0);
    var pixels=ctx.getImageData(0,0,width,height).data;
    // Compare local visible-band edges to register captures before combining pixels.
    // Reject flat or ambiguous images rather than guessing an alignment.
    function alignHistorical(history){
      var scores=[], stride=Math.max(1,Math.ceil(Math.min(width,height)/100));
      for(var shiftY=-4;shiftY<=4;shiftY++){
        for(var shiftX=-4;shiftX<=4;shiftX++){
          var bands=[{count:0,sumA:0,sumB:0,squareA:0,squareB:0,product:0},
            {count:0,sumA:0,sumB:0,squareA:0,squareB:0,product:0}];
          for(var y=6;y<height-6;y+=stride){
            for(var x=6;x<width-6;x+=stride){
              var a=(y*width+x)*4, b=((y+shiftY)*width+x+shiftX)*4;
              if(history[b+3]!==255) continue;
              for(var channel=1;channel<=2;channel++){
                var stats=bands[channel-1];
                var ax=pixels[a+4+channel]-pixels[a-4+channel];
                var ay=pixels[a+4*width+channel]-pixels[a-4*width+channel];
                var bx=history[b+4+channel]-history[b-4+channel];
                var by=history[b+4*width+channel]-history[b-4*width+channel];
                stats.count+=2; stats.sumA+=ax+ay; stats.sumB+=bx+by;
                stats.squareA+=ax*ax+ay*ay; stats.squareB+=bx*bx+by*by;
                stats.product+=ax*bx+ay*by;
              }
            }
          }
          var correlations=bands.map(function(s){
            var varianceA=s.squareA-s.sumA*s.sumA/s.count;
            var varianceB=s.squareB-s.sumB*s.sumB/s.count;
            return s.count>=160 && varianceA/s.count>25 && varianceB/s.count>25
              ? (s.product-s.sumA*s.sumB/s.count)/Math.sqrt(varianceA*varianceB) : NaN;
          });
          scores.push({x:shiftX,y:shiftY,red:correlations[0],green:correlations[1]});
        }
      }
      if(scores.some(s=>!Number.isFinite(s.red) || !Number.isFinite(s.green))) return null;
      function peak(band){
        var mean=scores.reduce((sum,s)=>sum+s[band],0)/scores.length;
        var spread=Math.sqrt(scores.reduce((sum,s)=>sum+(s[band]-mean)**2,0)/scores.length);
        var best=scores.reduce((a,b)=>b[band]>a[band]?b:a);
        return spread>0 && best[band]>mean+2*spread ? best : null;
      }
      var red=peak("red"), green=peak("green");
      if(!red || !green || Math.abs(red.x-green.x)>1 || Math.abs(red.y-green.y)>1 ||
          Math.abs(red.x)===4 || Math.abs(red.y)===4 ||
          Math.abs(green.x)===4 || Math.abs(green.y)===4) return null;
      var choices=scores.filter(s=>Math.abs(s.x-red.x)<=1 && Math.abs(s.y-red.y)<=1 &&
        Math.abs(s.x-green.x)<=1 && Math.abs(s.y-green.y)<=1 &&
        Math.abs(s.x)<4 && Math.abs(s.y)<4);
      return choices.reduce((a,b)=>b.red+b.green>a.red+a.green?b:a);
    }
    var historicalPixels=[];
    for(var capture of result.historicalImages||[]){
      try{
        var historicalImage=new Image();
        historicalImage.src="data:image/png;base64,"+capture.image;
        await historicalImage.decode();
        if(historicalImage.naturalWidth!==width || historicalImage.naturalHeight!==height) continue;
        ctx.clearRect(0,0,width,height);
        ctx.drawImage(historicalImage,0,0);
        var history=ctx.getImageData(0,0,width,height).data;
        var alignment=alignHistorical(history);
        if(alignment && Number.isFinite(capture.minutes))
          historicalPixels.push({pixels:history,alignment:alignment,minutes:capture.minutes});
      }catch(error){ /* Skip an unusable capture. */ }
    }
    var [west,south,east,north]=result.bounds, radius=6378137;
    var lon=Array.from({length:width+1},(_,x)=>(west+(east-west)*x/width)/radius*180/Math.PI);
    var lat=Array.from({length:height+1},(_,y)=>Math.atan(Math.sinh((north-(north-south)*y/height)/radius))*180/Math.PI);
    // Use nearby confirmed vegetation to resolve borderline infrared readings.
    // Keep nonvegetated pixels as barriers, including narrow paths between lawns.
    var confidence=new Uint8Array(width*height);
    for(var cell=0;cell<confidence.length;cell++){
      var band=4*cell, nir=pixels[band], red=pixels[band+1];
      var contrast=nir-red, sum=nir+red;
      if(contrast>12 && contrast>0.045*sum) confidence[cell]=2;
      else if(contrast>3 && contrast>0.012*sum) confidence[cell]=1;
    }
    var mask=new Uint8Array(confidence.length);
    for(var row=0;row<height;row++){
      for(var col=0;col<width;col++){
        var pos=row*width+col;
        if(!confidence[pos]) continue;
        var strong=0, nearby=0, total=0;
        for(var dy=-2;dy<=2;dy++){
          for(var dx=-2;dx<=2;dx++){
            if(row+dy<0 || row+dy>=height || col+dx<0 || col+dx>=width) continue;
            var neighbor=confidence[(row+dy)*width+col+dx];
            if(neighbor===2) strong++;
            if(neighbor) nearby++;
            total++;
          }
        }
        mask[pos]=confidence[pos]===2 ? nearby>=3 : strong>=4 && nearby>=0.56*total;
      }
    }
    // Compare visible brightness with vegetation in this image, so shaded
    // pixels are assessed relative to the actual capture's exposure.
    var vegetationLight=[];
    for(var cell=0;cell<confidence.length;cell++){
      if(confidence[cell]===2 && mask[cell])
        vegetationLight.push(pixels[4*cell+1]+pixels[4*cell+2]);
    }
    vegetationLight.sort((a,b)=>a-b);
    var shadeLevel=vegetationLight.length ? vegetationLight[Math.floor(vegetationLight.length/2)] : 0;
    var recoveredFromHistory=new Uint8Array(confidence.length), recoveredCount=0;
    if(historicalPixels.length>=2 && shadeLevel){
      var candidates=new Uint8Array(confidence.length);
      for(var cell=0;cell<confidence.length;cell++){
        var band=4*cell, row=Math.floor(cell/width), col=cell%width;
        var visible=pixels[band+1]+pixels[band+2];
        if(mask[cell] || !visible || visible>=shadeLevel) continue;
        var earliest=Infinity, latest=-Infinity, confirmed=0;
        for(var history of historicalPixels){
          var hx=col+history.alignment.x, hy=row+history.alignment.y;
          if(hx<0 || hx>=width || hy<0 || hy>=height) continue;
          var oldBand=4*(hy*width+hx), nir=history.pixels[oldBand], red=history.pixels[oldBand+1];
          if(history.pixels[oldBand+3]===255 && nir-red>12 && nir-red>0.045*(nir+red)){
            confirmed++;
            earliest=Math.min(earliest,history.minutes);
            latest=Math.max(latest,history.minutes);
          }
        }
        if(confirmed>=2 && latest-earliest>=45) candidates[cell]=1;
      }
      // Fill only candidate pixels connected to existing vegetation. Pavement
      // and other pixels without historical support remain barriers.
      var queue=new Int32Array(confidence.length), head=0, tail=0;
      for(var cell=0;cell<mask.length;cell++){
        if(mask[cell]) queue[tail++]=cell;
      }
      while(head<tail){
        var pos=queue[head++], col=pos%width, row=Math.floor(pos/width);
        var neighbors=[col>0?pos-1:-1,col+1<width?pos+1:-1,
          row>0?pos-width:-1,row+1<height?pos+width:-1];
        for(var neighbor of neighbors){
          if(neighbor<0 || !candidates[neighbor]) continue;
          candidates[neighbor]=0;
          mask[neighbor]=1;
          confidence[neighbor]=1;
          recoveredFromHistory[neighbor]=1;
          recoveredCount++;
          queue[tail++]=neighbor;
        }
      }
    }
    function makeRuns(weakOnly, darkOnly, recoveredOnly){
      var runs=[];
      for(var y=0;y<height;y++){
        var start=-1;
        for(var x=0;x<=width;x++){
          var pos=y*width+x;
          var band=4*pos, visible=pixels[band+1]+pixels[band+2];
          var plant=x<width && (recoveredOnly ? recoveredFromHistory[pos] : darkOnly ? recoveredFromHistory[pos] ||
            (!mask[pos] && visible>0 && visible<shadeLevel) :
            mask[pos] && (!weakOnly || confidence[pos]===1));
          if(plant && start<0) start=x;
          if(!plant && start>=0){
            runs.push([[[lon[start],lat[y]],[lon[start],lat[y+1]],[lon[x],lat[y+1]],
              [lon[x],lat[y]],[lon[start],lat[y]]]]);
            start=-1;
          }
        }
      }
      return runs;
    }
    var runs=makeRuns(false);
    if(!runs.length) return null;
    var cover=turf.intersect(turf.multiPolygon(runs),turf.feature(result.parcel));
    var partial=false;
    for(var cut of result.exclusions){
      if(!cover) break;
      try{ cover=turf.difference(cover,cut); }
      catch(error){ partial=true; }
    }
    if(!cover) return null;
    if(recoveredCount && result.exclusions.length){
      try{
        var recoveredRuns=makeRuns(false,false,true);
        var recovered=turf.intersect(turf.multiPolygon(recoveredRuns),turf.feature(result.parcel));
        var centerLat=(lat[0]+lat[height])/2*Math.PI/180;
        var cellMeters=(east-west)*Math.cos(centerLat)/width;
        for(var cut of result.exclusions){
          if(!recovered || !cover) break;
          var margin=turf.buffer(cut,cellMeters,{units:"meters"});
          var nearBuilding=margin?turf.intersect(recovered,margin):null;
          if(nearBuilding) cover=turf.difference(cover,nearBuilding);
        }
      }catch(error){ partial=true; }
    }
    if(!cover) return null;
    var pieces=turf.flatten(cover).features.filter(f=>turf.area(f)>=2);
    var inferred=null;
    if(pieces.length){
      // Clip the weak-pixel rows against the exact final lawn, including every cutout.
      try{
        var rows=makeRuns(true);
        if(rows.length){
          var finalLawn=turf.multiPolygon(pieces.map(f=>f.geometry.coordinates));
          inferred=turf.intersect(turf.multiPolygon(rows),finalLawn);
        }
      }catch(error){ partial=true; }
    }
    var darkArea=null, shadeCheckFailed=false;
    try{
      var darkRows=makeRuns(false,true);
      darkArea=darkRows.length ? turf.intersect(turf.multiPolygon(darkRows),turf.feature(result.parcel)) : null;
      for(var cut of result.exclusions){
        if(darkArea) darkArea=turf.difference(darkArea,cut);
      }
    }catch(error){ darkArea=null; shadeCheckFailed=true; }
    var flightTimes=historicalPixels.map(capture=>capture.minutes);
    var enoughViews=flightTimes.length>=2 && Math.max(...flightTimes)-Math.min(...flightTimes)>=45;
    return pieces.length ? {...result,completeImage:pixels.every((value,index)=>index%4!==3||value===255),inferred,darkArea,
      shadeUncertain:shadeCheckFailed || (!!darkArea && turf.area(darkArea)>=4 && (!enoughViews || recoveredCount>0)),
      partial:partial,
      viewsCompared:historicalPixels.length,
      status:"measured",features:pieces,processedRaster:true} : null;
  }

  const strategy=document.getElementById('strategy');
  let plotAutoWorker=null, plotAutoRequestId=0, scopeLayer=null;
  const modernAI=typeof Worker==='function'&&typeof WebAssembly==='object'&&typeof OffscreenCanvas==='function'&&typeof createImageBitmap==='function';
  if(!modernAI){strategy.value='classic';strategy.options[0].disabled=true;methodStatus.textContent='Classic selected: this browser can’t run the model.';}
  strategy.addEventListener('change',()=>{cancelLawnMeasurement();methodStatus.textContent=strategy.value==='classic'?'Classic selected.':'PlotAuto selected.';});
  function stopWorker(){
    if(plotAutoWorker)plotAutoWorker.terminate();
    plotAutoWorker=null;
  }
  function readPlotAuto(parcel, signal){
    if(signal.aborted)return Promise.reject(signal.reason);
    const worker=plotAutoWorker??(plotAutoWorker=new Worker('astra/n5/worker.js'));
    const id=++plotAutoRequestId;
    return new Promise((ok,no)=>{
      let timer;
      function finish(err,data,terminate=false){
        clearTimeout(timer);worker.removeEventListener('message',receive);
        worker.removeEventListener('error',fail);signal.removeEventListener('abort',abort);
        if(terminate)stopWorker();
        if(err)no(err);else ok(data);
      }
      function receive({data}){if(data?.id===id)finish(data.error?new Error(data.error):null,data.result);}
      function fail(){finish(new Error('Browser model unavailable'),null,true);}
      function abort(){finish(signal.reason||new Error('Cancelled'),null,true);}
      worker.addEventListener('message',receive);worker.addEventListener('error',fail,{once:true});
      signal.addEventListener('abort',abort,{once:true});
      timer=setTimeout(()=>finish(new Error('Browser model timed out'),null,true),24000);
      worker.postMessage({id,parcel,buildings:[]});
    });
  }
  function requestSignal(parent,ms){
    const aborter=new AbortController(), timer=setTimeout(()=>aborter.abort(),ms);
    const abort=()=>aborter.abort(parent.reason);
    if(parent?.aborted)abort();else parent?.addEventListener('abort',abort,{once:true});
    return {signal:aborter.signal,close(){clearTimeout(timer);parent?.removeEventListener('abort',abort);}};
  }
  function validScope(geometry){
    if(!['Polygon','MultiPolygon'].includes(geometry?.type))return false;
    const box=turf.bbox(geometry);
    if(!box.every(Number.isFinite))return false;
    return turf.distance([box[0],box[1]],[box[2],box[1]],{units:'meters'})<=198
      && turf.distance([box[0],box[1]],[box[0],box[3]],{units:'meters'})<=198;
  }
  async function getScope(pin,signal){
    if(signal.aborted)throw signal.reason;
    const [lat,lng]=pin, pt=turf.point([lng,lat]), exactKey=lng+','+lat;
    // Reuse only a recent successful point query for this exact pin. Never cache a miss or fallback.
    const recent=exactParcelScopes.get(exactKey);
    if(recent && recent.expires>Date.now())return recent.scope;
    // Prefer local county to statewide. At most two feeds, sequentially, one shared deadline.
    const clock=requestSignal(signal,6800);
    try{
      const candidates=parcelProviders(lng,lat).slice(0,2), primary=candidates[0];
      for(const provider of candidates){
        if(clock.signal.aborted)break;
        try{
          const {features}=await parcelFeatures(provider,lng+','+lat,'esriGeometryPoint',5,clock.signal);
          const f=features.filter(x=>validScope(x.geometry)&&turf.booleanPointInPolygon(pt,x))
            .sort((a,b)=>turf.area(a)-turf.area(b))[0];
          if(f){
            const scope={geometry:f.geometry,label:provider.area+' parcel outline'};
            if(provider===primary)putParcelCache(exactParcelScopes,exactKey,{scope,expires:Date.now()+60_000},12);
            return scope;
          }
        }catch{}
      }
    }finally{clock.close();}
    if(signal.aborted)throw signal.reason;
    const dlat=35/111195,dlon=dlat/Math.cos(lat*Math.PI/180);
    return {geometry:turf.bboxPolygon([lng-dlon,lat-dlat,lng+dlon,lat+dlat]).geometry,label:'230 ft window around pin, not a parcel boundary'};
  }
  function outlineScope(scope){
    if(scopeLayer)scopeLayer.remove();
    scopeLayer=L.geoJSON(scope.geometry,{interactive:false,style:{color:'#83dfff',weight:2,dashArray:'6,5',fill:false}}).addTo(map);
  }
  async function classicRaster(parcel,signal){
    const [w,s,e,n]=turf.bbox(parcel);
    const project=([x,y])=>[x*6378137*Math.PI/180,6378137*Math.asinh(Math.tan(y*Math.PI/180))];
    const bounds=[...project([w,s]),...project([e,n])];
    const q=new URLSearchParams({f:'image',bbox:bounds.join(','),bboxSR:'3857',imageSR:'3857',size:'96,96',format:'png32',
      adjustAspectRatio:'false',interpolation:'RSP_BilinearInterpolation',renderingRule:'{"rasterFunction":"None"}',bandIds:'3,0,1'});
    const time=requestSignal(signal,8500);
    try{
      const r=await fetch('https://apps.geo.fpac.usda.gov/geo-imagery/rest/services/naip/conus_naip/ImageServer/exportImage?'+q,{signal:time.signal,referrerPolicy:'no-referrer'});
      if(!r.ok||!r.headers.get('content-type')?.startsWith('image/png'))throw new Error('No USDA imagery here. You can still trace visible areas manually.');
      const blob=await r.blob();
      if(blob.size>2000000)throw new Error('Unexpected imagery response');
      const image=await new Promise((resolve,reject)=>{
        const fr=new FileReader();fr.onload=()=>resolve(String(fr.result).split(',')[1]);fr.onerror=reject;fr.readAsDataURL(blob);
      });
      if(signal.aborted)throw signal.reason;
      return await infraredLawn({image,bounds,parcel,exclusions:[]});
    }finally{time.close();}
  }
  async function measurePinnedLawn(){
    if(lawnRequest||pendingLawn||!pinLatLng)return;
    if(editing||drawing){toast('Finish editing or drawing before measuring.');return;}
    const request=new AbortController();lawnRequest=request;lawnButton.disabled=true;
    clearInference();lawnStatus.textContent='Finding the measurement boundary…';methodStatus.textContent='';
    try{
      const scope=await getScope(pinLatLng,request.signal);
      if(lawnRequest!==request)return;
      outlineScope(scope);
      const wantsAI=strategy.value==='auto'&&modernAI;
      let fallback=false;
      if(wantsAI){
        try{
          lawnStatus.textContent='Measuring lawn with PlotAuto…';
          const outcome=await readPlotAuto(scope.geometry,request.signal);
          if(lawnRequest!==request)return;
          methodStatus.textContent='PlotAuto · '+scope.label;
          const features=outcome.features;
          const review='Estimate only. Check pavement and the boundary; ground under trees is unverified.';
          pendingLawn=features.length?{status:'measured',plotAuto:true,parcel:scope.geometry,features,review}:{status:'no_lawn',plotAuto:true,review:'No lawn outline detected. Trace it manually if needed.'};
          applyMeasuredLawn();return;
        }catch(error){
          if(lawnRequest!==request||request.signal.aborted)return;
          console.info('PlotAuto fallback:',error.message);fallback=true;
        }
      }
      methodStatus.textContent=(fallback?'Classic · AI could not run · ':'Classic · ')+scope.label;
      lawnStatus.textContent='Checking vegetation with Classic infrared…';
      const result=await classicRaster(scope.geometry,request.signal);
      if(lawnRequest!==request)return;
      if(!result){lawnStatus.textContent='Classic did not find a clear outline. Trace the lawn manually if you can see it.';return;}
      pendingLawn=result;
      applyMeasuredLawn();
      lawnStatus.textContent='Classic estimates vegetation, not just grass. Check trees, shrubs and pavement before using the total.';
    }catch(e){
      if(lawnRequest===request){console.info('Classic measurement:',e.message);lawnStatus.textContent='Automatic measurement unavailable. You can still draw and edit areas manually.';}
    }finally{
      if(lawnRequest===request){lawnRequest=null;lawnButton.disabled=false;}
    }
  }

  lawnButton.addEventListener("click",function(){
    if((addressEdited||!pinLatLng)&&document.getElementById("addr").value.trim()){
      if(!document.getElementById("go").disabled) geocode(true);
    } else if(pinLatLng){
      measurePinnedLawn();
    } else toast("Find an address or drop a pin to measure its lawn.");
  });

  // Simplify only at measurement acceptance. Edits, Undo and restored geometry
  // must keep the coordinates the rep actually chose.
  function simplifyMeasuredPieces(pieces, result){
    const areas=pieces.map(piece=>turf.area(piece));
    const total=areas.reduce((sum,area)=>sum+area,0);
    const bounds=pieces.map(piece=>turf.bbox(piece));
    const parcel=result.parcel && turf.feature(result.parcel);
    return pieces.map((raw,index)=>{
      const [outer,...holes]=raw.geometry.coordinates;
      if(outer.length<=5 || !(areas[index]>=0.5)) return raw;
      const box=bounds[index];
      // Retained vertices can't expand a bounding box. Leave neighboring pieces
      // with overlapping boxes alone, including pieces that share a seam.
      if(bounds.some((b,i)=>i!==index && b[0]<=box[2] && box[0]<=b[2] &&
          b[1]<=box[3] && box[1]<=b[3])) return raw;
      const budget=Math.min(areas[index]*0.01,4.645152*areas[index]/total);
      try{
        if(turf.kinks(raw).features.length) return raw;
        const line=turf.lineString(outer);
        for(const meters of [0.5,0.25,0.1]){
          // 111700 m/degree bounds both axes at US latitudes. High-quality
          // Douglas-Peucker skips radial prefiltering and retains original coordinates.
          const ring=turf.simplify(line,{tolerance:meters/111700,highQuality:true}).geometry.coordinates;
          if(ring.length>=outer.length || ring.length<4) continue;
          const shell=turf.polygon([ring]);
          const candidate=turf.polygon([ring,...holes],{...raw.properties});
          if(turf.kinks(candidate).features.length ||
             holes.some(h=>!turf.booleanPointInPolygon(h[0],shell,{ignoreBoundary:true}))) continue;
          const area=turf.area(candidate);
          if(!(area>=0.5) || Math.abs(area-areas[index])>budget) continue;
          const gain=turf.difference(candidate,raw), loss=turf.difference(raw,candidate);
          // Charge both added and removed ground, even when net area cancels.
          if((gain?turf.area(gain):0)+(loss?turf.area(loss):0)>budget) continue;
          if(loss && result.inferred && turf.intersect(loss,result.inferred)) continue;
          if(gain && ((parcel && turf.difference(gain,parcel)) ||
             (result.exclusions||[]).some(cut=>turf.intersect(gain,cut)))) continue;
          return candidate;
        }
      }catch(error){ /* An ambiguous clip keeps the measured outline intact. */ }
      return raw;
    });
  }

  function applyMeasuredLawn(){
    if(!pendingLawn||drawing||editing) return;
    var result=pendingLawn;
    pendingLawn=null;
    lawnButton.disabled=false;
    confirmedZero=result.status==="no_lawn";
    if(result.status==="no_lawn"){
      if(shapes.some(function(shape){ return shape.automaticLawn; })){
        pushUndo();
        removeAutomaticLawnShapes();
      }
      if(result.plotAuto) clearInference();
      lawnStatus.textContent=result.review||"No lawn or planted area was detected in the aerial image.";
      render();
      return;
    }
    var combined=null, pieces, partial=!!result.partial;
    try{
      if(result.processedRaster||result.plotAuto){
        var prepared=rasterLawnPieces(result.features,result.plotAuto);
        pieces=prepared.pieces;
        partial=partial||prepared.partial;
        for(var piece of pieces) piece.properties.partial=partial;
      }else{
      var parcel=result.parcel?turf.feature(result.parcel):null;
      result.features.forEach(function(feature){
        try{
          var rings=feature.geometry.coordinates;
          var outer=turf.polygon([rings[0]]);
          if(feature.geometry.type!=="Polygon"||turf.kinks(feature).features.length||
              rings.slice(1).some(function(r){ return !turf.booleanPointInPolygon(r[0],outer,{ignoreBoundary:true}); })){
            throw new Error("Invalid lawn outline");
          }
          var clipped=parcel?turf.intersect(feature,parcel):feature;
          if(!clipped) throw new Error("Outline outside the parcel");
          combined=combined?turf.union(combined,clipped):clipped;
        } catch(error){
          partial=true;
        }
      });
      if(!combined) throw new Error("Empty lawn outline");
      (result.exclusions||[]).forEach(function(cutout){
        if(!combined) return;
        try{
          if(turf.kinks(cutout).features.length) throw new Error("Invalid cutout");
          combined=turf.difference(combined,cutout);
        } catch(error){
          partial=true;
        }
      });
      if(!combined){
        pendingLawn={status:"no_lawn"};
        applyMeasuredLawn();
        return;
      }
      var polygons=combined.geometry.type==="MultiPolygon"
        ? combined.geometry.coordinates : [combined.geometry.coordinates];
      pieces=polygons.map(function(rings){
        return turf.rewind(turf.polygon(rings,{automaticLawn:true,withoutParcel:!result.parcel,partial:partial}));
      })
        .filter(function(feature){ return turf.area(feature)>=0.5; });
      }
      if(!pieces.length) throw new Error("Lawn outline too small");
    } catch(error){
      lawnStatus.textContent="The imagery did not produce a usable lawn outline.";
      return;
    }
    if(!result.plotAuto) pieces=simplifyMeasuredPieces(pieces,result);
    pushUndo();
    if(result.plotAuto) clearInference();
    removeAutomaticLawnShapes();
    var added=pieces.map(addShapeFromGeoJSON).filter(Boolean);
    if(result.plotAuto){
      const batch={};
      for(const shape of added) disjointLawnBatch.set(shape,batch);
    }
    if(result.lidarYear){
      for(const shape of added) shape.layer.feature.properties.lidarYear=result.lidarYear;
    }
    if(result.processedRaster && added.length){
      inferredShapes=added.map(shape=>({shape,area:shape.m2}));
      var total=added.reduce((sum,shape)=>sum+shape.m2,0);
      var inferredArea=result.inferred?turf.area(result.inferred):0;
      for(const shape of added) Object.assign(shape.layer.feature.properties,{
        infrared:true,originalCount:added.length,originalArea:total,inferredPercent:(100*inferredArea/total).toFixed(1),
        viewsCompared:result.viewsCompared||0,lidarYear:result.lidarYear||""
      });
      if(result.inferred) inferredLayer=L.geoJSON(turf.flatten(result.inferred),{interactive:true,bubblingMouseEvents:true,
        onEachFeature:(_,patch)=>patch.on("click",()=>{if(!editing && !drawing && !dropping)selectLayer(patch,true);}),
        style:{color:"#fff",weight:1.5,fillColor:"#fff",fillOpacity:0.55}});
      document.getElementById("inferredCaption").textContent="Show inferred grass · "+
        (100*inferredArea/total).toFixed(1)+"% of estimate";
      showInferred.disabled=!inferredLayer;
      inferredControl.hidden=false;
    }
    lawnStatus.textContent=result.plotAuto?result.review:result.lidarElevated?
      "LiDAR shows elevated surfaces in a shaded area. Review the lawn outline.":
      result.shadeUncertain?(result.lidarUnavailable?
        "LiDAR unavailable. Review shaded areas.":"Shaded areas need a manual review."):"";
    render();
  }

  let searchEpoch=0;
  // Census lacks CORS. Its official JSONP response runs only in an opaque,
  // sandboxed iframe with no parent DOM, credentials, or unrestricted network.
  function censusLookup(address){
    return new Promise((resolve,reject)=>{
      const frame=document.createElement('iframe');
      frame.hidden=true;frame.sandbox='allow-scripts';frame.referrerPolicy='no-referrer';frame.title='Census geocoder';
      const url=new URL('https://geocoding.geo.census.gov/geocoder/locations/onelineaddress');
      url.search=new URLSearchParams({address,benchmark:'Public_AR_Current',format:'jsonp',callback:'plotCensus'});
      function clean(){clearTimeout(timer);window.removeEventListener('message',message);frame.remove();}
      function message(e){
        if(e.source!==frame.contentWindow||e.origin!=='null'||e.data?.kind!=='plot-census')return;
        clean();resolve(e.data.matches);
      }
      const safe=url.href.replace(/&/g,'&amp;').replace(/"/g,'&quot;');
      const nonce=crypto.randomUUID().replace(/-/g,'');
      frame.srcdoc='<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'nonce-'+nonce+'\' https://geocoding.geo.census.gov">'+'<script nonce="'+nonce+'">function plotCensus(data){parent.postMessage({kind:"plot-census",matches:data.result?.addressMatches?.slice(0,4)||[]},"*")}</'+'script><script src="'+safe+'"></'+'script>';
      const timer=setTimeout(()=>{clean();reject(new Error('Address lookup timed out'));},8500);
      window.addEventListener('message',message);document.body.append(frame);
    });
  }
  const addrEl=document.getElementById('addr'),go=document.getElementById('go');
  const suggest=document.getElementById('suggest'), addressHelp=document.getElementById('addressHelp');
  const GEO='https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/';
  addrEl.maxLength=160;
  let suggestions=[],activeSearchOption=-1,suggestDelay=null,searchRequest=null,suggestedQuery='';
  let searchReadyAfter=0, nextSuggestAt=0;
  function stopSearch(){
    clearTimeout(suggestDelay);suggestDelay=null;
    searchRequest?.abort();searchRequest=null;
  }
  function closeSuggestions(){
    suggest.replaceChildren();suggest.classList.remove('open');
    addrEl.setAttribute('aria-expanded','false');addrEl.removeAttribute('aria-activedescendant');
    activeSearchOption=-1;suggestions=[];suggestedQuery='';
  }
  function activeSuggestion(n){
    if(!suggestions.length)return;
    activeSearchOption=((n%suggestions.length)+suggestions.length)%suggestions.length;
    [...suggest.children].forEach((li,i)=>{
      li.setAttribute('aria-selected',String(i===activeSearchOption));
      li.classList.toggle('active',i===activeSearchOption);
    });
    const item=suggest.children[activeSearchOption];
    addrEl.setAttribute('aria-activedescendant',item.id);
    item.scrollIntoView({block:'nearest'});
  }
  function renderSuggestions(rows,q){
    closeSuggestions();
    if(!rows.length)return;
    suggestedQuery=q;suggestions=rows;
    rows.forEach((row,i)=>{
      const li=document.createElement('li');
      li.className='sug-item';li.id='address-option-'+i;
      li.setAttribute('role','option');li.setAttribute('aria-selected','false');
      li.textContent=row.text;
      li.addEventListener('pointerdown',e=>e.preventDefault());
      li.addEventListener('click',()=>geocode(false,row));
      suggest.append(li);
    });
    addrEl.setAttribute('aria-expanded','true');suggest.classList.add('open');
  }
  async function addressRequest(path,params,parent){
    const signal=requestSignal(parent,6800);
    try{
      const r=await fetch(GEO+path+'?'+new URLSearchParams({f:'json',...params}),{
        signal:signal.signal,referrerPolicy:'no-referrer'
      });
      if(r.status===429){searchReadyAfter=Date.now()+60000;throw new Error('Geocoder busy');}
      if(!r.ok)throw new Error('Geocoding unavailable');
      const d=await r.json();if(d.error)throw new Error('Geocoding unavailable');
      return d;
    }finally{signal.close();}
  }
  function queueSuggestions(){
    const q=addrEl.value.trim();
    if(q.length<5||q.length>160||/^-?\d+(?:\.\d+)?\s*,\s*-?\d/.test(q)||Date.now()<searchReadyAfter)return;
    const token=searchEpoch;
    const wait=Math.max(420,nextSuggestAt-Date.now());
    suggestDelay=setTimeout(async()=>{
      if(token!==searchEpoch||document.activeElement!==addrEl)return;
      const req=new AbortController();searchRequest=req;nextSuggestAt=Date.now()+900;
      try{
        const d=await addressRequest('suggest',{text:q,maxSuggestions:'6',countryCode:'USA'},req.signal);
        if(token!==searchEpoch||req.signal.aborted||document.activeElement!==addrEl)return;
        const rows=(Array.isArray(d.suggestions)?d.suggestions:[]).filter(x=>!x.isCollection&&typeof x.text==='string'&&typeof x.magicKey==='string').slice(0,6);
        renderSuggestions(rows,q);
        if(rows.length)addressHelp.textContent='Choose an address or press Enter to find it.';
      }catch{}finally{if(searchRequest===req)searchRequest=null;}
    },wait);
  }
  function coordinateMatch(q){
    const m=q.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
    return m?{location:{y:Number(m[1]),x:Number(m[2])},text:q,specific:true}:null;
  }
  function placeAddress(match,measure){
    const x=match?.location?.x,y=match?.location?.y;
    if(!Number.isFinite(x)||!Number.isFinite(y)||Math.abs(x)>180||Math.abs(y)>75)return false;
    placePin(y,x);addressEdited=false;
    if(match.text)addrEl.value=match.text;
    if(addressMarker)addressMarker.setTooltipContent('Check the pin against the property.');
    map.setView([y,x],19);
    addressHelp.textContent=match.specific?'Pin placed. Check it against the property.':'Approximate match. Check the pin or drop one on the lawn.';
    if(measure&&match.specific)measurePinnedLawn();
    return true;
  }
  async function geocode(measure=false,selected=null){
    const raw=addrEl.value.trim(), q=selected?.text||raw;
    if(!q||go.disabled)return;
    stopSearch();closeSuggestions();
    const token=++searchEpoch;const req=new AbortController();searchRequest=req;
    go.disabled=true;go.textContent='Finding…';addressHelp.textContent='Looking up that address…';
    try{
      let match=coordinateMatch(q);
      if(!match && Date.now()>=searchReadyAfter){
        try{
          const d=await addressRequest('findAddressCandidates',{
            singleLine:q,countryCode:'USA',maxLocations:'4',locationType:'rooftop',outSR:'4326',
            forStorage:'false',outFields:'Addr_type,Match_addr,StAddr,RegionAbbr',...(selected?{magicKey:selected.magicKey}:{})
          },req.signal);
          const candidates=Array.isArray(d.candidates)?d.candidates:[];
          const exact=candidates.find(c=>c.score>=85&&/^(PointAddress|Subaddress|StreetAddress|Parcel)$/.test(c.attributes?.Addr_type||''));
          const c=exact||candidates.find(c=>c.score>=85);
          if(c)match={location:c.location,text:c.attributes?.Match_addr||c.address,specific:!!exact};
        }catch{}
      }
      if(token!==searchEpoch||req.signal.aborted)return;
      if(!match && !selected){
        // Government lookup fallback only on an explicit search, never each keystroke.
        try{const c=(await censusLookup(q))[0];if(c)match={location:{x:c.coordinates?.x,y:c.coordinates?.y},text:c.matchedAddress,specific:true};}catch{}
      }
      if(token!==searchEpoch||req.signal.aborted)return;
      if(!placeAddress(match,measure)){
        addressHelp.textContent='No address found. Add a city and state, or drop a pin on the map.';
      }
    }finally{
      if(searchRequest===req)searchRequest=null;
      go.disabled=false;go.textContent='Find';
    }
  }
  go.onclick=()=>geocode();
  addrEl.addEventListener('input',()=>{
    addressEdited=true;searchEpoch++;stopSearch();closeSuggestions();
    addressHelp.textContent='';go.disabled=false;go.textContent='Find';
    queueSuggestions();
  });
  addrEl.addEventListener('keydown',e=>{
    if(e.key==='ArrowDown'&&suggestions.length){e.preventDefault();activeSuggestion(activeSearchOption+1);}
    else if(e.key==='ArrowUp'&&suggestions.length){e.preventDefault();activeSuggestion(activeSearchOption<0?suggestions.length-1:activeSearchOption-1);}
    else if(e.key==='Escape'&&suggestions.length){e.preventDefault();e.stopPropagation();stopSearch();closeSuggestions();}
    else if(e.key==='Enter'){
      e.preventDefault();geocode(false,suggestedQuery===addrEl.value.trim()?suggestions[activeSearchOption]:null);
    }
  });
  addrEl.addEventListener('blur',()=>setTimeout(()=>{
    if(document.activeElement!==addrEl){clearTimeout(suggestDelay);closeSuggestions();}
  },160));
  map.on('click',closeSuggestions);
  document.getElementById('sample').onclick=()=>{
    searchEpoch++;stopSearch();closeSuggestions();addressHelp.textContent='';addrEl.value='';addressEdited=false;placePin(...demoLocation);
    if(addressMarker)addressMarker.setTooltipContent('Public demonstration site');
    map.setView(demoLocation,19);measurePinnedLawn();
  };

  // Undo belongs to this mounted Plot document.
  var undoStack=[];

  function serialize(){
    return JSON.stringify({
      shapes:shapes.map(function(s){
        var geo=s.layer.toGeoJSON(false);
        return s.automaticLawn || geo.properties?.plotColor ? geo : geo.geometry;
      }),
      lines:lines.map(function(l){ const geo=l.layer.toGeoJSON(false);return geo.properties?.plotColor?geo:geo.geometry; }),
      groupColors:{...groupColors},
      pin:pinLatLng?{c:pinLatLng}:null
    });
  }
  // Take the snapshot before changing geometry so Undo can bring back what the rep saw.
  function pushUndo(){
    undoStack.push(serialize());
    if(undoStack.length>25) undoStack.shift();
  }
  function restoreFrom(d){
    shapes.slice().forEach(function(s){ group.removeLayer(s.layer); });
    lines.slice().forEach(function(l){ lineGroup.removeLayer(l.layer); });
    confirmedZero=false;shapes=[]; lines=[];
    if(d.groupColors){groupColors=readPalette(d.groupColors);savePalette();}
    (d.shapes||[]).forEach(function(g){
      if(g.properties?.automaticLawn&&pinLatLng&&(!d.pin?.c||
          Math.abs(d.pin.c[0]-pinLatLng[0])>1e-6||Math.abs(d.pin.c[1]-pinLatLng[1])>1e-6)) return;
      addShapeFromGeoJSON(g.type==="Feature"?g:{type:"Feature",properties:{},geometry:g});
    });
    (d.lines||[]).forEach(function(g){
      const feature=g.type==="Feature"?g:{type:"Feature",properties:{},geometry:g};
      var pl=L.geoJSON(feature).getLayers()[0];
      pl.setStyle(lineStyle(feature.properties));
      var m=0; try{ m=turf.length(pl.toGeoJSON(),{units:"kilometers"})*1000; }catch(e){}
      registerLine(pl,m);
    });
  }
  document.addEventListener("keydown",function(e){
    if(!(e.ctrlKey||e.metaKey)||e.shiftKey) return;
    if(e.key!=="z"&&e.key!=="Z") return;
    if(e.target&&(e.target.tagName==="INPUT"||e.target.tagName==="TEXTAREA"||e.target.tagName==="SELECT")) return;
    if(drawing) return;                               // Backspace already undoes vertices mid-draw
    if(editing){ toast("Finish or Esc the edit first."); return; }
    e.preventDefault();
    if(!undoStack.length){ toast("Nothing to undo."); return; }
    try{ restoreFrom(JSON.parse(undoStack.pop())); render(); toast("Undone."); }catch(eZ){}
  });

  try{
    var savedU=localStorage.getItem(UNIT_KEY);
    if(savedU==="ft2"||savedU==="m2"||savedU==="ac"){
      unit=savedU;
      document.querySelectorAll(".seg.units button").forEach(function(b){
        b.setAttribute("aria-pressed",b.getAttribute("data-unit")===savedU?"true":"false");
      });
    }
  }catch(e){}
  // Discard the obsolete automatic draft from older versions.
  // A saved drawing belongs to an earlier call. Drop old autosaves so reloading cannot attach that lawn to the next caller.
  try{ localStorage.removeItem("plot-state-v1"); }catch(e){}
  // v2 key: re-defaults parcels ON for browsers that stored "off" under the
  // old key before ON became the default. Turning them off still sticks.
  var pv=null; try{ pv=localStorage.getItem("plot-parcels-v2"); }catch(e){}
  if(pv==="1") setParcels(true);else setParcels(false);
  render();
})();
