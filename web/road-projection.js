// Ordered route membership is presentation metadata, not extra ROAD relationships.
export const ROUTE_STATES={"road-1":"current","road-2":"road2","road-3":"road3",rail:"railCurrent"};
export function projectRoads(model) {
 const {nodes,from,to,roadName,highway,blocked,closed,isolated,routeEdges=[],alternativeEdges=[],routeMembership=null,origin=-1,dest=-1,assets=[],transport=[],exits=[]}=model;
 const n=nodes.length,m=from.length,route=new Set(routeEdges),alternative=new Set(alternativeEdges),pairs=[],pairMap=new Map(),incident=Array.from({length:n},()=>[]);
 const routeIds=k=>routeMembership?.[k]??[...(route.has(k)?["road-1"]:[]),...(alternative.has(k)?["road-2"]:[])];
 const state=k=>closed[k]||blocked[from[k]]||blocked[to[k]]?"closed":ROUTE_STATES[routeIds(k)[0]]??(isolated[from[k]]&&isolated[to[k]]?"isolated":"road");
 const signature=k=>state(k)+":"+routeIds(k).join(",");
 const identity=k=>JSON.stringify([roadName[k]??"",highway?.[k]??null]);
 for(let k=0;k<m;k++){
  const u=from[k],v=to[k],a=Math.min(u,v),b=Math.max(u,v),key=a+":"+b;
  let p=pairMap.get(key);if(!p){p={id:pairs.length,a,b,ab:[],ba:[]};pairMap.set(key,p);pairs.push(p);incident[a].push(p);if(b!==a)incident[b].push(p);}
  (u===a?p.ab:p.ba).push(k);
 }
 const other=(p,i)=>p.a===i?p.b:p.a;
 const out=(p,i)=>p.a===i?p.ab:p.ba;
 const incoming=(p,i)=>p.a===i?p.ba:p.ab;
 const keep=new Uint8Array(n);
 const protect=i=>{if(Number.isInteger(i)&&i>=0&&i<n)keep[i]=1;};
 protect(origin);protect(dest);for(const a of assets)for(const {i} of a.access)protect(i);for(const e of exits)protect(e.i);for(const t of transport)for(const {i} of t.access)protect(i);
 for(let i=0;i<n;i++){
  const ps=incident[i];if(ps.length!==2||ps.some(p=>p.a===p.b||p.ab.length>1||p.ba.length>1)){keep[i]=1;continue;}
  const [a,b]=ps,edges=[...a.ab,...a.ba,...b.ab,...b.ba];
  // Retain intersections, parallel segments, identity boundaries, state boundaries and one-way transitions.
  if(new Set(edges.map(identity)).size!==1){keep[i]=1;continue;}
  const compatible=(x,y)=>x.length===y.length&&(!x.length||signature(x[0])===signature(y[0]));
  if(!compatible(incoming(a,i),out(b,i))||!compatible(incoming(b,i),out(a,i))||
      [other(a,i),other(b,i)].some(j=>!!blocked[i]!==!!blocked[j]||!!isolated[i]!==!!isolated[j]))keep[i]=1;
 }
 const visited=new Uint8Array(pairs.length),stretches=new Map(),nodeToStretch=new Map(),edgeToStretch=new Array(m);
 const walk=(start,first)=>{
  const vertices=[start],sequence=[];let u=start,p=first;
  while(p&&!visited[p.id]){
   visited[p.id]=1;sequence.push(p);u=other(p,u);vertices.push(u);
   if(keep[u])break;
   p=incident[u].find(q=>q.id!==p.id);
  }
  if(!sequence.length)return;
  const forward=[],reverse=[];
  for(let j=0;j<sequence.length;j++){forward.push(...out(sequence[j],vertices[j]));reverse.unshift(...incoming(sequence[j],vertices[j]));}
  const all=[...forward,...reverse],id="s"+all.reduce((a,b)=>Math.min(a,b),Infinity);
  const paths=sequence.length===1?all.map(k=>[k]):[forward,reverse].filter(p=>p.length);
  const s={id,vertices,paths,edgeIndexes:all,label:roadName[all[0]]||"Unnamed road",states:[...new Set(all.map(state))]};
  stretches.set(id,s);
  for(const k of all){if(edgeToStretch[k]!==undefined)throw Error("Duplicate projected road segment");edgeToStretch[k]=id;}
  for(const i of vertices.slice(1,-1)){if(keep[i]||nodeToStretch.has(i))throw Error("Invalid interior node");nodeToStretch.set(i,id);}
 };
 // All components with semantic endpoints first.
 for(let i=0;i<n;i++)if(keep[i])for(const p of incident[i])if(!visited[p.id])walk(i,p);
 // A pure cycle needs two anchors; otherwise it would disappear or become a zero-length self-loop.
 for(const p of pairs)if(!visited[p.id]){
  keep[p.a]=1;keep[p.b]=1;walk(p.a,p);for(const q of incident[p.b])if(!visited[q.id])walk(p.b,q);
 }
 if(edgeToStretch.some(x=>x===undefined)||edgeToStretch.filter(Boolean).length!==m)throw Error("Incomplete projected road coverage");
 for(let i=0;i<n;i++)if(!keep[i]&&!nodeToStretch.has(i))throw Error("Missing road junction");
 return {keep,stretches,nodeToStretch,edgeToStretch,state,routeIds,originalNodes:n,originalEdges:m};
}

export function nearestGraphNode(candidates,x,y,radius){
 let best=null,dist=radius*radius;
 for(const c of candidates){
  if(c.hidden||!Number.isFinite(c.x)||!Number.isFinite(c.y))continue;
  const d=(c.x-x)**2+(c.y-y)**2;
  if(d<dist||(d===dist&&(!best||String(c.key)<String(best.key)))){best=c;dist=d;}
 }
 return best?.key??null;
}
