import relate, time, shutil, heapq, random
from build_graph import build
nodes, edges = build("paradise.osm")
shutil.rmtree("./paradise_g", ignore_errors=True)
db = relate.connect("./paradise_g")

def q(s, p=None):
    return list(db.execute(s, p or {}))

t=time.time()
ids = sorted(nodes)
rows = [{"id": n, "lat": nodes[n][0], "lon": nodes[n][1]} for n in ids]
for i in range(0, len(rows), 2000):
    q("UNWIND $r AS x CREATE (:Junction {id:x.id, lat:x.lat, lon:x.lon})", {"r": rows[i:i+2000]})
q("CREATE INDEX junction_id IF NOT EXISTS FOR (j:Junction) ON (j.id)")
print("nodes in", round(time.time()-t,2), "s")

t=time.time()
erows = [{"u":u,"v":v,"w":w,"hw":hw,"name":nm,"len":L,"spd":sp,"time":L/sp} for (u,v,w,hw,nm,L,sp) in edges]
for i in range(0, len(erows), 2000):
    q("UNWIND $r AS x MATCH (a:Junction {id:x.u}), (b:Junction {id:x.v}) "
      "CREATE (a)-[:ROAD {way:x.w, highway:x.hw, name:x.name, length:x.len, speed:x.spd, time:x.time, blocked:false, risk:0.0}]->(b)", {"r": erows[i:i+2000]})
print("edges in", round(time.time()-t,2), "s")
print(q("MATCH (j:Junction) RETURN count(j) AS n"), q("MATCH ()-[r:ROAD]->() RETURN count(r) AS n"))
db.commit() if hasattr(db,'commit') else None

# adjacency read time
t=time.time()
adj = q("MATCH (a:Junction)-[r:ROAD]->(b:Junction) WHERE r.blocked = false RETURN a.id AS u, b.id AS v, r.time AS t, r.risk AS risk")
print("read adjacency", len(adj), "rows in", round(time.time()-t,2), "s")

# hops shortestPath in Cypher
random.seed(1)
a, b = random.sample(ids, 2)
t=time.time()
try:
    r = q("MATCH (a:Junction {id:$a}), (b:Junction {id:$b}), p = shortestPath((a)-[:ROAD*..400]->(b)) RETURN length(p) AS hops", {"a":a,"b":b})
    print("cypher shortestPath", r, round(time.time()-t,3), "s")
except Exception as e:
    print("sp err", str(e)[:200])

# spatial functions
for s in ["RETURN point.distance(point({latitude:39.75,longitude:-121.6}), point({latitude:39.76,longitude:-121.6})) AS d",
          "MATCH (j:Junction) WHERE point.distance(point({latitude:j.lat,longitude:j.lon}), point({latitude:39.7596,longitude:-121.6219})) < 500 RETURN count(j) AS n"]:
    t=time.time()
    try: print(q(s), round(time.time()-t,3),"s")
    except Exception as e: print("ERR", str(e)[:200])
