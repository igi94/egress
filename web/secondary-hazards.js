// Hypothetical, deterministic secondary effects. No meteorological,
// hydrological, structural, toxicity or real-world evacuation prediction.
// Coordinates are the application's projected metres, x east and y south.
export const SECONDARY_LIMITS=Object.freeze({distanceMin:200,distanceMax:5000,widthMin:100,widthMax:3000,maxEffects:50});
const finite=(v,min,max)=>typeof v==="number"&&Number.isFinite(v)&&v>=min&&v<=max;
const key=v=>typeof v==="string"&&/^[\w-]{1,100}$/.test(v);
const point=p=>Array.isArray(p)&&p.length>=2&&p.slice(0,2).every(Number.isFinite);
export function validateSmoke(s){
  if(!s||!finite(s.direction,0,360)||!finite(s.distance,SECONDARY_LIMITS.distanceMin,SECONDARY_LIMITS.distanceMax)||!finite(s.width,SECONDARY_LIMITS.widthMin,SECONDARY_LIMITS.widthMax)||![.25,.5,1].includes(s.intensity))throw Error("Invalid hypothetical smoke parameters");
  return {direction:s.direction%360,distance:s.distance,width:s.width,intensity:s.intensity};
}
// The direction is explicitly TOWARD, clockwise from geographic north.
// A simple tapered footprint; no claim about a true plume or concentration.
export function smokePolygon(center,params){
  if(!point(center))throw Error("Invalid smoke origin");
  const s=validateSmoke(params),a=s.direction*Math.PI/180;
  const forward=[Math.sin(a),-Math.cos(a)],side=[Math.cos(a),Math.sin(a)];
  const p=(d,w)=>[center[0]+forward[0]*d+side[0]*w,center[1]+forward[1]*d+side[1]*w];
  return [p(0,-s.width*.12),p(s.distance*.35,-s.width*.32),p(s.distance,-s.width*.5),p(s.distance,s.width*.5),p(s.distance*.35,s.width*.32),p(0,s.width*.12)];
}
// Intersection footprint can include edges whose endpoints are outside the
// polygon. Existing route weights are junction-based: use both endpoints
// of touched edges conservatively and label it a coarse exposure proxy.
export function smokeWeights({affected,ks,eu,ev,blocked},intensity){
  if(![.25,.5,1].includes(intensity))throw Error("Invalid exposure weight");
  const ids=new Set(affected);
  for(const k of ks){ids.add(eu[k]);ids.add(ev[k]);}
  return [...ids].filter(i=>Number.isSafeInteger(i)&&i>=0&&i<blocked.length&&!blocked[i]).sort((a,b)=>a-b).map(i=>({i,w:intensity}));
}
export const SECONDARY_TYPES=Object.freeze({smoke:"fire",bridge_damage:"flood",landslide:"flood",debris:"flood"});
// Stable event keys are independent of volatile Relate hazard IDs. Damage
// retains its source event reference even when that event is removed.
export function validateEffect(effect){
  if(!effect||!key(effect.id)||!key(effect.parent)||effect.id===effect.parent||!Object.hasOwn(SECONDARY_TYPES,effect.type)||typeof effect.parentLabel!=="string"||effect.parentLabel.length>200)throw Error("Invalid secondary effect");
  const clean={id:effect.id,parent:effect.parent,parentLabel:effect.parentLabel,type:effect.type};
  if(effect.type==="smoke")return {...clean,params:validateSmoke(effect.params)};
  return clean;
}
// Each source must be a primary fire or flood. Missing parents are allowed
// only for persistent damage, not for smoke. No nested effects/cycles.
export function validateEffects(effects,events){
  if(!Array.isArray(effects)||effects.length>SECONDARY_LIMITS.maxEffects)throw Error("Too many secondary effects");
  const parents=new Map(events.map(e=>[e.id,e])),seen=new Set(),smokeParents=new Set(),out=[],effectIds=new Set(effects.map(e=>e?.id)),labels=new Map();
  for(const raw of effects){
    const e=validateEffect(raw),parent=parents.get(e.parent);
    if(seen.has(e.id)||parents.has(e.id)||effectIds.has(e.parent)||labels.has(e.parent)&&labels.get(e.parent)!==e.parentLabel||parent&&parent.kind!==SECONDARY_TYPES[e.type]||e.type==="smoke"&&(!parent||smokeParents.has(e.parent)))throw Error("Conflicting secondary effect");
    labels.set(e.parent,e.parentLabel);
    if(e.type==="smoke")smokeParents.add(e.parent);
    seen.add(e.id);out.push(e);
  }
  return out;
}
// Removing the primary fire removes its hypothetical smoke. Flood damage
// persists independently; repairing one item never reopens another blocker.
export function afterPrimaryRemoval(effects,parent){
  return effects.filter(e=>!(e.parent===parent&&e.type==="smoke"));
}
export function phaseVariants(events,effects,parent=null){
  const floodKeys=new Set(events.filter(e=>e.kind==="flood"&&(!parent||e.id===parent)).map(e=>e.id));
  const activeDamage=effects.filter(e=>e.type!=="smoke"&&(!parent||e.parent===parent));
  return {
    active:{reopen:[]},
    waterReceded:{reopen:[...floodKeys]},
    damageRepaired:{reopen:[...floodKeys,...activeDamage.map(e=>e.id)]}
  };
}
// Build explicit auditable source -> effect references. A source retained
// only as provenance is not an active blocker.
export function secondaryRelations(events,effects){
  const active=new Set(events.map(e=>e.id));
  return effects.map(e=>({source:e.parent,target:e.id,source_label:e.parentLabel,source_active:active.has(e.parent),relation:"GENERATES_HYPOTHETICALLY",effect:e.type}));
}
