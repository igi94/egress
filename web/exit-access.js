// Read-only directed free-flow accessibility. All baseline-connected junctions
// are included; disconnected ones count as zero reachable exits, not zero minutes.
export function rankExitAccess({N,exits,blk,closed,eu,inStart,inEdge,outStart,outEdge,etime,ename,normalReach,X,Y,Heap}){
  const targets=[...new Set(exits.map(e=>e.i))];
  if(!targets.length)return {error:"This territory has no model exits."};
  const reach=new Uint32Array(N),best=new Float64Array(N).fill(Infinity);
  for(const t of targets){
    if(blk[t])continue;
    const dist=new Float64Array(N).fill(Infinity),heap=new Heap();dist[t]=0;heap.push(0,t);
    while(heap.size){
      const [d,v]=heap.pop();if(d>dist[v])continue;
      for(let p=inStart[v];p<inStart[v+1];p++){
        const k=inEdge[p],u=eu[k];if(blk[u]||blk[v]||closed[k]||!Number.isFinite(etime[k])||etime[k]<0)continue;
        const c=d+etime[k];if(c<dist[u]){dist[u]=c;heap.push(c,u);}
      }
    }
    for(let i=0;i<N;i++)if(Number.isFinite(dist[i])){reach[i]++;best[i]=Math.min(best[i],dist[i]);}
  }
  let minx=Infinity,miny=Infinity,maxx=-Infinity,maxy=-Infinity,cx=0,cy=0,count=0;
  for(let i=0;i<N;i++)if(normalReach[i]){minx=Math.min(minx,X[i]);maxx=Math.max(maxx,X[i]);miny=Math.min(miny,Y[i]);maxy=Math.max(maxy,Y[i]);cx+=X[i];cy+=Y[i];count++;}
  if(!count)return {error:"No baseline-connected road network."};
  cx/=count;cy/=count;
  const cs=Math.max(maxx-minx,maxy-miny,1)/5,cols=Math.max(1,Math.ceil((maxx-minx)/cs)),rows=Math.max(1,Math.ceil((maxy-miny)/cs));
  const cells=new Map();
  for(let i=0;i<N;i++)if(normalReach[i]){
    const col=Math.min(cols-1,Math.floor((X[i]-minx)/cs)),row=Math.min(rows-1,Math.floor((Y[i]-miny)/cs)),id=row*cols+col;
    let c=cells.get(id);if(!c){c={id,row,col,nodes:[]};cells.set(id,c);}c.nodes.push(i);
  }
  const median=a=>{if(!a.length)return null;const b=[...a].sort((x,y)=>x-y),m=b.length>>1;return b.length%2?b[m]:(b[m-1]+b[m])/2;};
  const dirs=["East","North-east","North","North-west","West","South-west","South","South-east"];
  const ranked=[];
  for(const c of cells.values()){
    const n=c.nodes.length,cut=c.nodes.filter(i=>reach[i]===0).length,live=c.nodes.filter(i=>reach[i]>0);
    const mx=c.nodes.reduce((s,i)=>s+X[i],0)/n,my=c.nodes.reduce((s,i)=>s+Y[i],0)/n,dx=mx-cx,dy=cy-my;
    const direction=Math.hypot(dx,dy)>cs*.7?dirs[Math.round(Math.atan2(dy,dx)/(Math.PI/4))&7]:"Central";
    const names=new Map();for(const i of c.nodes)for(let p=outStart[i];p<outStart[i+1];p++){const nm=ename[outEdge[p]];if(nm)names.set(nm,(names.get(nm)??0)+1);}
    const road=[...names].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]))[0]?.[0];
    const id="R"+(c.row+1)+"C"+(c.col+1);
    ranked.push({cell_id:id,area:direction+" · "+id+(road?" near "+road:""),junctions:n,cut_off_junctions:cut,reachable_junctions:n-cut,small_sample:n<30,
      cutFraction:cut/n,median_exits_reachable:median(c.nodes.map(i=>reach[i])),minutes:median(live.map(i=>best[i]/60))});
  }
  ranked.sort((a,b)=>a.cutFraction-b.cutFraction||b.median_exits_reachable-a.median_exits_reachable||(a.minutes??Infinity)-(b.minutes??Infinity)||a.cell_id.localeCompare(b.cell_id));
  const results=ranked.map(({cutFraction,minutes,...r},i)=>({...r,rank:i+1,share_cut_off_pct:Math.round(cutFraction*1000)/10,median_minutes_to_nearest_exit:minutes===null?null:Math.round(minutes*10)/10}));
  return {total_exits:targets.length,areas_ranked:results.length,baseline_connected_junctions:count,covered_junctions:results.reduce((s,r)=>s+r.junctions,0),results,hardest:results.slice(-3).reverse().map(r=>r.area),
    method:"Coarse square grid of up to 5 by 5 cells covering all baseline-connected junctions. Reverse directed free-flow shortest paths to each model exit. Rank by exact fraction newly cut off, then median reachable exits across all baseline-connected junctions (zeros included), then median minutes among reachable junctions only.",
    limits:"Grid cells are not actual neighbourhoods. Cells with fewer than 30 junctions are marked small samples. No congestion, safety, shelter availability or capacity is modeled. Unreachable times are unavailable, not zero."};
}
