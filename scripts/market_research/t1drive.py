import json, re, math, time, os, sys, urllib.request
WORK=os.environ.get('MR_WORK', os.path.expanduser('~/fm-jobs/market_research'))  # downloads + caches
cfg=open(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','..','config.js')).read()
U=re.search(r"SUPABASE_URL = '([^']+)'",cfg).group(1); K=re.search(r"SUPABASE_KEY = '([^']+)'",cfg).group(1)
def sql(q):
    req=urllib.request.Request(U+'/rest/v1/rpc/exec_sql',data=json.dumps({'query':q}).encode(),headers={'apikey':K,'Authorization':'Bearer '+K,'Content-Type':'application/json'})
    j=json.load(urllib.request.urlopen(req,timeout=90))
    if isinstance(j,dict) and j.get('error'): raise Exception(str(j)[:300])
    return j
R=3958.8
def d(a,b,c,e):
    p1,p2=math.radians(a),math.radians(c); dl=math.radians(e-b)
    return 2*R*math.asin(math.sqrt(math.sin((p2-p1)/2)**2+math.cos(p1)*math.cos(p2)*math.sin(dl/2)**2))
mk=[];off=0
while True:
    page=sql(f"SELECT id,name,latitude,longitude,phase,tier,office_tier FROM market_research_markets WHERE latitude IS NOT NULL ORDER BY id OFFSET {off} LIMIT 1000"); mk+=page
    if len(page)<1000: break
    off+=1000
t1=[m for m in mk if m['phase']=='shortlisted' and (m['tier']==1 or m['office_tier']==1)]
print('T1 towns (either view):',len(t1),flush=True)
work={}
for m in mk:
    la,lo=float(m['latitude']),float(m['longitude'])
    c=[t for t in t1 if t['id']!=m['id'] and abs(float(t['latitude'])-la)<0.35 and d(la,lo,float(t['latitude']),float(t['longitude']))<=20]
    if c: work[m['id']]=c
print('markets needing a drive-time lookup:',len(work),'pairs:',sum(len(v) for v in work.values()),flush=True)
if len(sys.argv)>1 and sys.argv[1]=='count': sys.exit()
cache=json.load(open(os.path.join(WORK,'t1drive_cache.json'))) if os.path.exists(os.path.join(WORK,'t1drive_cache.json')) else {}
mpos={m['id']:m for m in mk}
n=0
for mid,c in work.items():
    key=mid+'|'+','.join(sorted(t['id'] for t in c))
    if key in cache: continue
    m=mpos[mid]
    coords=';'.join([f"{float(m['longitude']):.5f},{float(m['latitude']):.5f}"]+[f"{float(t['longitude']):.5f},{float(t['latitude']):.5f}" for t in c])
    url=f"https://router.project-osrm.org/table/v1/driving/{coords}?sources=0&annotations=duration"
    for attempt in range(4):
        try:
            j=json.load(urllib.request.urlopen(urllib.request.Request(url,headers={'User-Agent':'market-research-batch/1.0'}),timeout=30))
            if j.get('code')=='Ok':
                cache[key]={t['id']:j['durations'][0][i+1] for i,t in enumerate(c)}; break
        except Exception as e:
            time.sleep(3*(attempt+1))
    n+=1
    if n%100==0: json.dump(cache,open(os.path.join(WORK,'t1drive_cache.json'),'w')); print(n,'/',len(work),flush=True)
    time.sleep(1.0)
json.dump(cache,open(os.path.join(WORK,'t1drive_cache.json'),'w')); print('lookups done',flush=True)
