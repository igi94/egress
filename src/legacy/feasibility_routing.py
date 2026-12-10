import relate, time, heapq, random, math
db = relate.connect("./paradise_g")
def q(s, p=None): return list(db.execute(s, p or {}))
ids = [r["id"] for r in q("MATCH (j:Junction) RETURN j.id AS id")]
random.seed(7)
src, dst = random.sample(ids, 2)

t=time.time()
r = q("MATCH (s:Junction {id:$src}) MATCH (d:Junction {id:$dst}) MATCH p = shortestPath((s)-[:ROAD*..400]->(d)) RETURN length(p) AS hops", {"src":src,"dst":dst})
print("cypher shortestPath hops:", r, round(time.time()-t,3), "s")

def route(src, dst):
    adj = {}
    for r in q("MATCH (a:Junction)-[r:ROAD]->(b:Junction) WHERE r.blocked = false RETURN a.id AS u, b.id AS v, r.time AS t, r.risk AS k"):
        adj.setdefault(r["u"], []).append((r["v"], r["t"] * (1 + r["k"])))
    dist = {src: 0.0}; prev = {}; pq = [(0.0, src)]
    while pq:
        d, u = heapq.heappop(pq)
        if u == dst: break
        if d > dist.get(u, 1e18): continue
        for v, w in adj.get(u, ()):
            nd = d + w
            if nd < dist.get(v, 1e18):
                dist[v] = nd; prev[v] = u; heapq.heappush(pq, (nd, v))
    if dst not in dist: return None, None
    path = [dst]
    while path[-1] != src: path.append(prev[path[-1]])
    return dist[dst], path[::-1]

t=time.time(); base, path = route(src, dst); print("base route", round(base), "s weighted,", len(path), "nodes, computed in", round(time.time()-t,3), "s")

# a fire at the midpoint of the route
mid = path[len(path)//2]
m = q("MATCH (j:Junction {id:$id}) RETURN j.lat AS lat, j.lon AS lon", {"id":mid})[0]
t=time.time()
q("""MATCH (a:Junction)-[r:ROAD]->(b:Junction)
     WHERE point.distance(point({latitude:a.lat,longitude:a.lon}), point({latitude:$lat,longitude:$lon})) < 400
     SET r.risk = 5.0""", m)
print("fire applied in", round(time.time()-t,3), "s;", q("MATCH ()-[r:ROAD]->() WHERE r.risk > 0 RETURN count(r) AS n"))
t=time.time(); c1, p1 = route(src, dst); print("route with fire:", None if c1 is None else (round(c1), len(p1)), round(time.time()-t,3), "s; changed:", p1 != path)

# block a road on the new path
if p1:
    u, v = p1[len(p1)//2], p1[len(p1)//2+1]
    q("MATCH (a:Junction {id:$u})-[r:ROAD]->(b:Junction {id:$v}) SET r.blocked = true", {"u":u,"v":v})
    c2, p2 = route(src, dst); print("route with block:", None if c2 is None else (round(c2), len(p2)), "changed:", p2 != p1)

# what-if with rollback
db.autocommit = False
q("MATCH ()-[r:ROAD]->() WHERE r.highway = 'secondary' SET r.blocked = true")
c3, p3 = route(src, dst); print("WHAT-IF all secondary blocked:", None if c3 is None else round(c3))
db.rollback()
db.autocommit = True
print("after rollback blocked secondary:", q("MATCH ()-[r:ROAD]->() WHERE r.highway='secondary' AND r.blocked = true RETURN count(r) AS n"))
