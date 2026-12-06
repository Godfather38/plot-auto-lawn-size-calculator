
import {createStreetMap} from './street-map.js';

export function mountReferenceMap(L,m,aerial){
const roadPane=m.createPane('referenceRoads');roadPane.style.zIndex=270;roadPane.style.pointerEvents='none';
let mode='hybrid';
const selector=L.control({position:'topright'});
let group, hint;
const layers=createStreetMap(L,m,{onUnavailable(){
  if(mode!=='aerial'){setMode('aerial');hint.textContent='Map labels unavailable. Aerial imagery is still on.';}
}});
const {street,roadsOverSatellite,names}=layers;
m.getPane('mapLabels').style.zIndex=380;
function setMode(next){
  mode=next;
  for(const [layer,visible] of [[aerial,next!=='streets'],[street,next==='streets'],[roadsOverSatellite,next==='hybrid'],[names,next!=='aerial']]){
    if(visible&&!m.hasLayer(layer))m.addLayer(layer);
    if(!visible&&m.hasLayer(layer))m.removeLayer(layer);
  }
  m.getContainer().dataset.referenceMap=next;
  if(group)for(const button of group.querySelectorAll('button'))button.setAttribute('aria-pressed',String(button.dataset.mode===next));
  if(hint)hint.textContent={hybrid:'USDA aerial imagery with roads and place names',aerial:'USDA aerial imagery only',streets:'Roads, parks, and waterways'}[next];
}
selector.onAdd=()=>{
  const card=L.DomUtil.create('section','reference-card');L.DomEvent.disableClickPropagation(card);L.DomEvent.disableScrollPropagation(card);
  const title=document.createElement('div');title.className='reference-title';
  title.append(document.createTextNode('MAP VIEW'));
  const north=document.createElement('span');north.textContent='↑ N';north.title='North is up';title.append(north);card.append(title);
  group=document.createElement('div');group.className='reference-modes';group.setAttribute('role','group');group.setAttribute('aria-label','Map view');
  for(const [key,label] of [['aerial','Aerial'],['hybrid','Hybrid'],['streets','Streets']]){
    const b=document.createElement('button');b.type='button';b.textContent=label;b.dataset.mode=key;b.setAttribute('aria-pressed',String(key===mode));b.onclick=()=>setMode(key);group.append(b);
  }
  hint=document.createElement('div');hint.className='reference-hint';hint.setAttribute('role','status');card.append(group,hint);return card;
};
selector.addTo(m);
m.zoomControl.setPosition('topright');
L.control.scale({position:'bottomright',imperial:true,metric:true,maxWidth:96}).addTo(m);
setMode(mode);

}
