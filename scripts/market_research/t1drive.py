# T1-within-15-min drive with a FIXED reference set (snapshot tiers) so it can't cascade.
import json, re, math, time, os, sys, subprocess, urllib.request
WORK=os.environ.get('MR_WORK', os.path.expanduser('~/fm-jobs/market_research'))  # caches
cfg=open(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','..','config.js')).read()
U=re.search(r"SUPABASE_URL = '([^']+)'",cfg).group(1); K=re.search(r"SUPABASE_KEY = '([^']+)'",cfg).group(1)
LABEL=os.environ.get('T1_LABEL','2026-12-14 pre data-gap fixes (steps 1-5)')
def sql(q):
    req=urllib.request.Request(U+'/rest/v1/rpc/exec_sql',data=json.dumps({'query':q}).encode(),headers={'apikey':K,'Authorization':'Bearer '+K,'Content-Type':'application/json'})
    j=json.load(urllib.request.urlopen(req,timeout=90))
    if isinstance(j,dict) and j.get('error'): raise Exception(str(j)[:300])
    return j
def paged(q):
    out=[];off=0
    while True:
        p=sql(f"{q} ORDER BY 1 OFFSET {off} LIMIT 1000"); out+=p
        if len(p)<1000: return out
        off+=1000
R=3958.8
def d(a,b,c,e):
    p1,p2=math.radians(a),math.radians(c); dl=math.radians(e-b)
    return 2*R*math.asin(math.sqrt(math.sin((p2-p1)/2)**2+math.cos(p1)*math.cos(p2)*math.sin(dl/2)**2))
mk=paged("SELECT id,latitude,longitude FROM market_research_markets WHERE latitude IS NOT NULL")
snap={r['market_id']:r for r in paged(f"SELECT market_id,tier,office_tier FROM market_research_rank_snapshots WHERE label='{LABEL}'")}
pos={m['id']:(float(m['latitude']),float(m['longitude'])) for m in mk}
t1=[i for i,r in snap.items() if (r['tier']==1 or r['office_tier']==1) and i in pos]
print('reference T1 towns:',len(t1),flush=True)
pairs={}
for key,v in (json.load(open(os.path.join(WORK,'t1drive_cache.json'))) if os.path.exists(os.path.join(WORK,'t1drive_cache.json')) else {}).items():
    o=key.split('|')[0]
    for t,s in v.items(): pairs[o+'|'+t]=s
if os.path.exists(os.path.join(WORK,'t1pairs.json')): pairs.update(json.load(open(os.path.join(WORK,'t1pairs.json'))))
cand={}
for m in mk:
    la,lo=pos[m['id']]
    c=[t for t in t1 if t!=m['id'] and abs(pos[t][0]-la)<0.35 and d(la,lo,*pos[t])<=20]
    if c: cand[m['id']]=c
todo={o:[t for t in c if o+'|'+t not in pairs] for o,c in cand.items()}
todo={o:c for o,c in todo.items() if c}
print('markets with candidates:',len(cand),'needing lookups:',len(todo),flush=True)
n=0
for o,c in todo.items():
    pts=[pos[o]]+[pos[t] for t in c]
    url="https://router.project-osrm.org/table/v1/driving/"+';'.join(f"{b:.5f},{a:.5f}" for a,b in pts)+"?sources=0&annotations=duration"
    for attempt in range(4):
        try:
            j=json.loads(subprocess.run(['curl','-s','-m','30','-A','market-research-batch/1.0',url],capture_output=True,text=True).stdout)
            if j.get('code')=='Ok':
                for i,t in enumerate(c): pairs[o+'|'+t]=j['durations'][0][i+1]
                break
        except Exception: pass
        time.sleep(3*(attempt+1))
    n+=1
    if n%100==0: json.dump(pairs,open(os.path.join(WORK,'t1pairs.json'),'w')); print(n,'/',len(todo),flush=True)
    time.sleep(1.0)
json.dump(pairs,open(os.path.join(WORK,'t1pairs.json'),'w'))
c=sql("SELECT id,target_min,target_min_office FROM market_research_criteria WHERE name='Number of Tier 1 Office markets within 15 minute drive'")[0]
tr=c['target_min'] or 1; to=c['target_min_office'] or tr
rows=[]; anyc=0
for m in mk:
    ok=[t for t in cand.get(m['id'],[]) if pairs.get(m['id']+'|'+t) is not None and pairs[m['id']+'|'+t]<=900]
    n_off=sum(1 for t in ok if snap[t]['office_tier']==1); n_res=sum(1 for t in ok if snap[t]['tier']==1)
    anyc+= 1 if (n_off or n_res) else 0
    rows.append(f"('{m['id']}','{c['id']}',{round(min(100,n_off/tr*100))},{round(min(100,n_res/to*100))},{n_off},'{n_off} T1 Office ≤15 min drive (Res view) · {n_res} T1 Res ≤15 min drive (Office view)','OSRM free-flow drive time between town centre points; T1 set = tiers of snapshot {LABEL} (fixed so the criterion cannot feed back into itself)','phase2_t1office',now())")
for i in range(0,len(rows),800):
    sql("INSERT INTO market_research_scores (market_id,criterion_id,value_numeric,value_numeric_office,raw_value,value_text,source,updated_by,updated_at) VALUES "+",".join(rows[i:i+800])+" ON CONFLICT (market_id,criterion_id) DO UPDATE SET value_numeric=EXCLUDED.value_numeric,value_numeric_office=EXCLUDED.value_numeric_office,raw_value=EXCLUDED.raw_value,value_text=EXCLUDED.value_text,source=EXCLUDED.source,updated_by=EXCLUDED.updated_by,updated_at=now()")
print('written',len(rows),'markets with a T1 within 15 min:',anyc,flush=True)
