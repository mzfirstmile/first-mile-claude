import os, csv, json, sys, urllib.request, re
WORK=os.environ.get('MR_WORK', os.path.expanduser('~/fm-jobs/market_research'))  # downloads + caches
import shapefile
from shapely.geometry import shape, Point
from shapely.strtree import STRtree
cfg=open(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','..','config.js')).read()
U=re.search(r"SUPABASE_URL = '([^']+)'",cfg).group(1); K=re.search(r"SUPABASE_KEY = '([^']+)'",cfg).group(1)
def sql(q):
    req=urllib.request.Request(U+'/rest/v1/rpc/exec_sql',data=json.dumps({'query':q}).encode(),headers={'apikey':K,'Authorization':'Bearer '+K,'Content-Type':'application/json'})
    j=json.load(urllib.request.urlopen(req,timeout=60))
    if isinstance(j,dict) and j.get('error'): raise Exception(j)
    return j
# counties
sf=shapefile.Reader(os.path.join(WORK,'dl/county/cb_2020_us_county_500k.shp'))
flds=[f[0] for f in sf.fields[1:]]
geoms=[];fips=[]
for sr in sf.shapeRecords():
    rec=dict(zip(flds,sr.record)); geoms.append(shape(sr.shape.__geo_interface__)); fips.append(rec['GEOID'])
tree=STRtree(geoms)
# CHR LE
r=csv.reader(open(os.path.join(WORK,'dl/chr/chr2024.csv'),encoding='latin-1')); next(r); next(r)
le={x[2]:(float(x[321]),x[4],x[3]) for x in r if x[321] and x[1]!='000'}
# markets
mk=[]; off=0
while True:
    page=sql(f"SELECT id,name,state,latitude,longitude,census_place_geoid FROM market_research_markets WHERE latitude IS NOT NULL ORDER BY id OFFSET {off} LIMIT 1000")
    mk+=page
    if len(page)<1000: break
    off+=1000
print('markets',len(mk))
assign={}
for m in mk:
    g=str(m.get('census_place_geoid') or '')
    if re.fullmatch(r'\d{5}',g): assign[m['id']]=g; continue
    p=Point(float(m['longitude']),float(m['latitude']))
    hit=None
    for i in tree.query(p):
        if geoms[i].contains(p): hit=fips[i]; break
    if not hit:  # point on coast/water edge: nearest county within ~2 km
        i=tree.nearest(p); 
        if geoms[i].distance(p) < 0.02: hit=fips[i]
    if hit: assign[m['id']]=hit
print('assigned',len(assign),'no county',len(mk)-len(assign))
json.dump(assign,open(os.path.join(WORK,'county_assign.json'),'w'))
miss=[f for f in set(assign.values()) if f not in le]; print('counties w/o LE',len(miss),miss[:10])
