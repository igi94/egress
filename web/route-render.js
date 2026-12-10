// Display-only centerline union. Never used by routing or Relate.
// A geometry key may coincide even for different mapped ways. This is a
// visual union only, NOT evidence of a shared physical infrastructure.
export const ROUTE_COLORS={"road-1":"#3ea6ff","road-2":"#a6db68","road-3":"#edc16c",rail:"#49e1c4",blocked:"#ff3fa4"};
export const SHARED_ROAD_COLOR="#d1e4f6";
const same=(a,b)=>a[0]===b[0]&&a[1]===b[1];
/** Return original centered geometry for labels and a single paint run per
 * unique geometry edge, coalescing adjacent edges with identical membership.
 * No normal offsets, synthetic bends, or duplicate strokes at any zoom.
 * Inputs are never changed. */
export function buildRoadDisplay(runs){
  const membership=new Map();
  for(const r of runs)for(const s of r.segments){
    if(!membership.has(s.key))membership.set(s.key,new Set());
    membership.get(s.key).add(r.id);
  }
  const seen=new Set(),strokes=[];
  const centered=runs.map(r=>{
    const pieces=r.segments.map(s=>({...s,shared:membership.get(s.key).size>1,ids:[...membership.get(s.key)].sort()}));
    let current=null;
    for(const s of pieces){
      if(seen.has(s.key)||same(s.a,s.b)){current=null;continue;}
      seen.add(s.key);
      const signature=s.ids.join("|");
      if(!current||current.signature!==signature||!same(current.points.at(-1),s.a)){
        current={signature,ids:s.ids,keys:[],points:[s.a]};strokes.push(current);
      }
      current.keys.push(s.key);current.points.push(s.b);
    }
    const points=pieces.length?[pieces[0].a,...pieces.map(s=>s.b)]:[];
    return {...r,pieces,points};
  });
  return {runs:centered,strokes};
}
/** A shared line remains visible for either selected option; its color
 * follows selection. Without selection use one neutral solid centerline. */
export function roadStrokeStyle(ids,selected){
  const active=!selected||ids.includes(selected);
  return {color:ids.length>1?(selected&&active?ROUTE_COLORS[selected]:SHARED_ROAD_COLOR):ROUTE_COLORS[ids[0]],alpha:active?1:.22,dash:ids.length===1&&ids[0]==="rail"?[6,4]:[],width:selected&&active?4:3.2};
}
