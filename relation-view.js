export function layoutRelations(nodes,edges,previous=new Map()){
 const w=360,h=410,pad=27;
 const pts=nodes.map((n,i)=>({...n,x:w/2+Math.cos(i*2.399963)*Math.sqrt(i+1)*29,y:h/2+Math.sin(i*2.399963)*Math.sqrt(i+1)*29}));
 for(const n of pts){const p=previous.get(n.key);if(p){n.x=p.x;n.y=p.y;}}
 const by=new Map(pts.map(n=>[n.key,n]));
 for(let iter=0;iter<170;iter++){
   const forces=pts.map(n=>[(w/2-n.x)*.012,(h/2-n.y)*.012]);
   for(let i=0;i<pts.length;i++)for(let j=i+1;j<pts.length;j++){
     const a=pts[i],b=pts[j],dx=b.x-a.x,dy=b.y-a.y,d=Math.max(1,Math.hypot(dx,dy)),f=Math.min(8,1500/(d*d)+Math.max(0,43-d)*.27);
     forces[i][0]-=dx/d*f;forces[i][1]-=dy/d*f;forces[j][0]+=dx/d*f;forces[j][1]+=dy/d*f;
   }
   for(const e of edges){const a=by.get(e.from),b=by.get(e.to);if(!a||!b)continue;const dx=b.x-a.x,dy=b.y-a.y,d=Math.max(1,Math.hypot(dx,dy)),f=(d-62)*.075;const i=pts.indexOf(a),j=pts.indexOf(b);forces[i][0]+=dx/d*f;forces[i][1]+=dy/d*f;forces[j][0]-=dx/d*f;forces[j][1]-=dy/d*f;}
   for(let i=0;i<pts.length;i++){if(previous.has(pts[i].key))continue;pts[i].x=Math.max(pad,Math.min(w-pad,pts[i].x+forces[i][0]));pts[i].y=Math.max(pad,Math.min(h-pad,pts[i].y+forces[i][1]));}
 }
 return pts;
}

export function makeRelationGraph(model){
 const nodes=new Map(),edges=new Map();
 const key=(kind,id)=>kind+":"+String(id);
 const add=(kind,id,label,state="normal",category=kind,priority=0)=>{const k=key(kind,id);if(!nodes.has(k))nodes.set(k,{key:k,kind,id,label:String(label),state,category,priority});return k;};
 const join=(from,to,relation,state="normal",path=null)=>{if(from===to||!nodes.has(from)||!nodes.has(to))return;const k=JSON.stringify([from,to,relation,path]);if(!edges.has(k))edges.set(k,{from,to,relation,state,...(path?{path}:{})});};
 const routeNodes=new Set(model.routeNodes??[]),routeEdges=new Set(model.routeEdges??[]);
 const junction=(i)=>{if(!Number.isInteger(i)||i<0||i>=model.nodes.length)return null;const state=model.blocked[i]?"blocked":routeNodes.has(i)?"route":model.isolated[i]?"isolated":"normal";return add("junction",model.nodes[i][0],i===model.origin?"Your position":"Road node",state,"junction",i===model.origin?3:0);};
 const road=(k)=>{if(!Number.isInteger(k)||k<0||k>=model.from.length)return;const u=model.from[k],v=model.to[k],a=junction(u),b=junction(v);if(!a||!b)return;const state=model.closed[k]||model.blocked[u]||model.blocked[v]?"blocked":routeEdges.has(k)?"route":model.isolated[u]&&model.isolated[v]?"isolated":"normal";join(a,b,"Road",state);};
 for(const h of model.hazards.slice(0,10)){
   const a=add("hazard",h.id,h.label,"hazard","hazard",3);
   if(h.segment){const s=h.segment,b=add("segment",s.id,s.label||"Closed road","blocked","segment",2);join(a,b,"Blocks","blocked");const u=junction(s.u),v=junction(s.v);if(u)join(b,u,"From","blocked");if(v)join(b,v,"To","blocked");}
   else if(Number.isInteger(h.core)){const b=junction(h.core);if(b)join(a,b,"Blocks","blocked");}
 }
 const rs=model.routeEdges??[];
 if(model.origin>=0)junction(model.origin);
 const exit=model.exits.find(e=>e.i===model.routeNodes?.[model.routeNodes.length-1])??model.exits[0];
 if(exit){const a=add("exit",exit.i,exit.name==="Unnamed road"?exit.side+" exit":exit.name,model.blocked[exit.i]?"blocked":routeNodes.has(exit.i)?"route":"normal","exit",2),b=junction(exit.i);if(b)join(a,b,"At",routeNodes.has(exit.i)?"route":"normal");}
 const chosen=[];
 for(const category of ["building","service","responder","service"]){
   const candidates=model.assets.filter(a=>a.category===category&&a.access.length&&!chosen.some(x=>x.id===a.id));
   const score=a=>(a.isolated?100:0)+(a.responseLost?30:0)+(a.access.some(x=>nodes.has(key("junction",model.nodes[x.i]?.[0])))?20:0)+(a.name?2:0);
   let best=null;for(const a of candidates)if(!best||score(a)>score(best))best=a;
   if(best)chosen.push(best);
 }
 for(const a of chosen){const s=add("asset",a.id,a.label,a.isolated||a.responseLost?"isolated":"normal",a.category,3);const accesses=[...a.access].sort((a,b)=>Number(nodes.has(key("junction",model.nodes[b.i]?.[0])))-Number(nodes.has(key("junction",model.nodes[a.i]?.[0]))));for(const {i} of accesses.slice(0,2)){const j=junction(i);if(j)join(s,j,"Road access",a.isolated?"isolated":"normal");}}
 const z=model.zones.find(z=>chosen.some(a=>a.zone===z.id)&&z.junctions.some(i=>model.isolated[i]))??model.zones.find(z=>z.junctions.some(i=>model.isolated[i]))??model.zones.find(z=>chosen.some(a=>a.zone===z.id));
 if(z){const a=add("zone",z.id,"Census area",z.junctions.some(i=>model.isolated[i])?"isolated":"normal","zone",2);for(const s of chosen.filter(x=>x.zone===z.id))join(a,key("asset",s.id),"Contains");const i=z.junctions.find(i=>nodes.has(key("junction",model.nodes[i]?.[0])))??z.junctions.find(i=>model.isolated[i])??z.junctions[0];const b=junction(i);if(b)join(a,b,"Contains");}
 // Compress the full current directed route at semantic boundaries and regular intervals.
 // Each displayed path stores all original edge indexes in order. Never bridge a missing or blocked edge.
 if(rs.length){
   const pathNodes=model.routeNodes??[];
   const anchors=new Set([0,rs.length]);
   const stride=Math.max(1,Math.ceil(rs.length/9));
   for(let i=stride;i<rs.length;i+=stride)anchors.add(i);
   for(let i=0;i<pathNodes.length;i++){
     if(nodes.has(key("junction",model.nodes[pathNodes[i]]?.[0])))anchors.add(i);
     if(i>0&&i<rs.length&&model.names?.[rs[i]]!==model.names?.[rs[i-1]]&&anchors.size<16)anchors.add(i);
   }
   const order=[...anchors].sort((a,b)=>a-b);
   for(let i=1;i<order.length;i++){
     const start=order[i-1],end=order[i],path=rs.slice(start,end);
     if(!path.length||path.some((k,j)=>model.closed[k]||model.blocked[model.from[k]]||model.blocked[model.to[k]]||(j>0&&model.to[path[j-1]]!==model.from[k])))continue;
     const a=junction(model.from[path[0]]),b=junction(model.to[path[path.length-1]]);
     if(!a||!b)continue;
     const n=nodes.get(a),name=model.names?.[path[0]];
     if(n&&n.id!==model.nodes[model.origin]?.[0]&&name){n.label=name;n.priority=2;}
     join(a,b,path.length===1?"Road":"Verified route path","route",path);
   }
 }
 // Include only actual directed roads between already selected junctions, at most 18 extra edges.
 const included=new Set([...nodes.values()].filter(n=>n.kind==="junction").map(n=>String(n.id)));let extras=0;
 for(let k=0;k<model.from.length&&extras<18;k++){const u=model.from[k],v=model.to[k];if(included.has(String(model.nodes[u]?.[0]))&&included.has(String(model.nodes[v]?.[0]))){const old=edges.size;road(k);if(edges.size>old)extras++;}}
 return {nodes:[...nodes.values()],edges:[...edges.values()]};
}

const NS="http://www.w3.org/2000/svg";
const colors={normal:"#778a9f",hazard:"#ffad66",blocked:"#ff6476",route:"#45afff",isolated:"#bb95f5"};
export function renderRelationGraph(svg,graph,onSelect){
 const old=svg.__relationPositions??new Map();
 const pts=layoutRelations(graph.nodes,graph.edges,old),by=new Map(pts.map(n=>[n.key,n]));
 svg.__relationPositions=new Map(pts.map(n=>[n.key,{x:n.x,y:n.y}]));
 const element=(tag,attrs={})=>{const el=document.createElementNS(NS,tag);for(const [k,v] of Object.entries(attrs))el.setAttribute(k,String(v));return el;};
 svg.replaceChildren();
 const lines=element("g",{"aria-hidden":"true"});
 const paired=new Set();
 for(const e of graph.edges){const a=by.get(e.from),b=by.get(e.to);if(!a||!b)continue;const pair=[e.from,e.to].sort().join("|")+"|"+e.state;if(paired.has(pair))continue;paired.add(pair);
 const line=element("line",{x1:a.x,y1:a.y,x2:b.x,y2:b.y,stroke:colors[e.state], "stroke-width":e.state==="route"?2.8:e.state==="blocked"?2.1:1.15,"stroke-opacity":e.state==="normal"?.48:.93,"stroke-dasharray":e.state==="isolated"?"4 3":"none","data-from":e.from,"data-to":e.to});const title=element("title");title.textContent=e.relation+(e.path?.length>1?" · "+e.path.length+" directed segments":"");line.append(title);lines.append(line);}
 svg.append(lines);
 const labels=element("g",{"aria-hidden":"true","pointer-events":"none"}), marks=element("g");
 const occupied=[];
 for(const n of [...pts].sort((a,b)=>b.priority-a.priority)){
   if(!n.priority)continue;
   const label=n.label.length>20?n.label.slice(0,19)+"…":n.label;
   const width=label.length*6.2+6;
   const options=[[0,21],[0,-17],[13,4],[-13,4]];
   for(const [dx,dy] of options){const anchor=dx>0?"start":dx<0?"end":"middle";const x=n.x+dx,y=n.y+dy,left=anchor==="start"?x:anchor==="end"?x-width:x-width/2,rect={left,right:left+width,top:y-11,bottom:y+3};
     if(rect.left<3||rect.right>357||rect.top<2||rect.bottom>408||occupied.some(r=>!(rect.right<r.left||rect.left>r.right||rect.bottom<r.top||rect.top>r.bottom))||pts.some(p=>p!==n&&p.x>rect.left-7&&p.x<rect.right+7&&p.y>rect.top-7&&p.y<rect.bottom+7))continue;
     const t=element("text",{x,y,"text-anchor":anchor,fill:"#dfe8f3","font-size":11.5,"paint-order":"stroke",stroke:"#111922","stroke-width":3,"stroke-linejoin":"round"});t.textContent=label;labels.append(t);occupied.push(rect);break;
   }
 }
 for(const n of pts){const group=element("g",{transform:"translate("+n.x+" "+n.y+")",tabindex:0,role:"button","aria-label":n.label+" · "+n.state,"aria-pressed":"false","data-relation-node":n.key});
 const radius=n.kind==="hazard"?9:n.kind==="junction"?6:8;
 group.append(element("circle",{r:19,fill:"transparent",class:"relation-hit"}));
 group.append(element("circle",{r:radius+5,fill:"none",stroke:"#f5faff","stroke-width":1.8,class:"relation-ring",visibility:"hidden"}));
 group.append(element("circle",{r:radius,fill:colors[n.state],stroke:"#111922","stroke-width":1.2}));
 const title=element("title");title.textContent=n.label+" · "+n.category+" · "+n.state;group.append(title);
 group.addEventListener("click",()=>onSelect(n));group.addEventListener("keydown",ev=>{if(ev.key==="Enter"||ev.key===" "){ev.preventDefault();onSelect(n);}});marks.append(group);}
 svg.append(marks,labels);
}
export function selectRelationNode(svg,selection){
 const key=selection?selection.kind+":"+String(selection.id):null;
 for(const n of svg.querySelectorAll("[data-relation-node]")){const selected=n.dataset.relationNode===key;n.setAttribute("aria-pressed",String(selected));n.querySelector(".relation-ring").setAttribute("visibility",selected?"visible":"hidden");}
 for(const e of svg.querySelectorAll("[data-from]")){const incident=key&&(e.dataset.from===key||e.dataset.to===key);e.classList.toggle("relation-highlight",!!incident);e.classList.toggle("relation-muted",!!key&&!incident);}
}

export function bindRelationCamera(svg,fit){
 const home=[0,0,360,410];let box=[...home],points=new Map(),gesture=null,suppress=false;
 const apply=()=>svg.setAttribute("viewBox",box.join(" "));
 const reset=()=>{box=[...home];points.clear();gesture=null;suppress=false;apply();};
 fit.onclick=reset;svg.__fitRelations=reset;
 const scale=(factor,cx,cy)=>{const rect=svg.getBoundingClientRect(),rx=(cx-rect.left)/rect.width,ry=(cy-rect.top)/rect.height;
   const w=Math.min(900,Math.max(120,box[2]*factor)),h=w*410/360;
   box=[box[0]+(box[2]-w)*rx,box[1]+(box[3]-h)*ry,w,h];apply();};
 svg.addEventListener("wheel",e=>{e.preventDefault();scale(Math.exp(e.deltaY*.0015),e.clientX,e.clientY);},{passive:false});
 svg.addEventListener("pointerdown",e=>{points.set(e.pointerId,[e.clientX,e.clientY]);if(points.size===1){gesture={start:[e.clientX,e.clientY],last:[e.clientX,e.clientY]};suppress=false;}else if(points.size===2){const [a,b]=[...points.values()];gesture={distance:Math.hypot(a[0]-b[0],a[1]-b[1])};suppress=true;}});
 svg.addEventListener("pointermove",e=>{
   if(!points.has(e.pointerId))return;points.set(e.pointerId,[e.clientX,e.clientY]);
   if(points.size===2){const [a,b]=[...points.values()],d=Math.hypot(a[0]-b[0],a[1]-b[1]);if(gesture?.distance>0&&d>0)scale(gesture.distance/d,(a[0]+b[0])/2,(a[1]+b[1])/2);gesture={distance:d};suppress=true;return;}
   if(!gesture?.start)return;
   if(Math.hypot(e.clientX-gesture.start[0],e.clientY-gesture.start[1])>5)suppress=true;
   if(suppress){const rect=svg.getBoundingClientRect(),k=Math.max(box[2]/rect.width,box[3]/rect.height);box[0]-=(e.clientX-gesture.last[0])*k;box[1]-=(e.clientY-gesture.last[1])*k;apply();}
   gesture.last=[e.clientX,e.clientY];
 });
 const end=e=>{points.delete(e.pointerId);if(points.size===0)gesture=null;};
 svg.addEventListener("pointerup",end);svg.addEventListener("pointercancel",end);svg.addEventListener("pointerleave",end);
 svg.addEventListener("click",e=>{if(suppress){e.stopImmediatePropagation();e.preventDefault();suppress=false;}},true);
}
