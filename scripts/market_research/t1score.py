# Usage: t1score.py miles15|drive15|drive25  (drive modes need t1drive.py's OSRM cache t1pairs.json). Live mode since 2026-12-14: miles15.
import json, re, math, os, sys, urllib.request
WORK=os.environ.get('MR_WORK', os.path.expanduser('~/fm-jobs/market_research'))
cfg=open(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','..','config.js')).read()
U=re.search(r"SUPABASE_URL = '([^']+)'",cfg).group(1); K=re.search(r"SUPABASE_KEY = '([^']+)'",cfg).group(1)
MODE=sys.argv[1]; LABEL=os.environ.get('T1_LABEL','2026-12-14 pre data-gap fixes (steps 1-5)')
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
pairs=json.load(open(os.path.join(WORK,'t1pairs.json')))
c=sql("SELECT id,target_min,target_min_office FROM market_research_criteria WHERE name='Number of Tier 1 Office markets within 15 minute drive'")[0]
tr=c['target_min'] or 1; to=c['target_min_office'] or tr
if MODE=='miles15': lab,src='within 15 mi','straight-line 15 mi between town centre points'
else:
    mins=int(MODE[5:]); lab,src=f'≤{mins} min drive',f'OSRM free-flow drive ≤{mins} min between town centre points'
rows=[]
for m in mk:
    la,lo=pos[m['id']]; ok=[]
    for t in t1:
        if t==m['id'] or abs(pos[t][0]-la)>0.35: continue
        if MODE=='miles15':
            if d(la,lo,*pos[t])<=15: ok.append(t)
        else:
            s=pairs.get(m['id']+'|'+t)
            if s is not None and s<=mins*60: ok.append(t)
    n_off=sum(1 for t in ok if snap[t]['office_tier']==1); n_res=sum(1 for t in ok if snap[t]['tier']==1)
    rows.append(f"('{m['id']}','{c['id']}',{round(min(100,n_off/tr*100))},{round(min(100,n_res/to*100))},{n_off},'{n_off} T1 Office {lab} (Res view) · {n_res} T1 Res {lab} (Office view)','{src}; T1 set = tiers of snapshot {LABEL} (fixed, no feedback)','phase2_t1office',now())")
for i in range(0,len(rows),800):
    sql("INSERT INTO market_research_scores (market_id,criterion_id,value_numeric,value_numeric_office,raw_value,value_text,source,updated_by,updated_at) VALUES "+",".join(rows[i:i+800])+" ON CONFLICT (market_id,criterion_id) DO UPDATE SET value_numeric=EXCLUDED.value_numeric,value_numeric_office=EXCLUDED.value_numeric_office,raw_value=EXCLUDED.raw_value,value_text=EXCLUDED.value_text,source=EXCLUDED.source,updated_by=EXCLUDED.updated_by,updated_at=now()")
print(MODE,'written')
