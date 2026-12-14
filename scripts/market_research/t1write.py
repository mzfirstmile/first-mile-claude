import os, json, re, urllib.request
WORK=os.environ.get('MR_WORK', os.path.expanduser('~/fm-jobs/market_research'))  # downloads + caches
cfg=open(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','..','config.js')).read()
U=re.search(r"SUPABASE_URL = '([^']+)'",cfg).group(1); K=re.search(r"SUPABASE_KEY = '([^']+)'",cfg).group(1)
def sql(q):
    req=urllib.request.Request(U+'/rest/v1/rpc/exec_sql',data=json.dumps({'query':q}).encode(),headers={'apikey':K,'Authorization':'Bearer '+K,'Content-Type':'application/json'})
    j=json.load(urllib.request.urlopen(req,timeout=90))
    if isinstance(j,dict) and j.get('error'): raise Exception(str(j)[:300])
    return j
cache=json.load(open(os.path.join(WORK,'t1drive_cache.json')))
mk=[];off=0
while True:
    page=sql(f"SELECT id,phase,tier,office_tier FROM market_research_markets WHERE latitude IS NOT NULL ORDER BY id OFFSET {off} LIMIT 1000"); mk+=page
    if len(page)<1000: break
    off+=1000
tiers={m['id']:m for m in mk}
dur={}
for key,v in cache.items(): dur[key.split('|')[0]]=v
c=sql("SELECT id,target_min,target_min_office FROM market_research_criteria WHERE name='Number of Tier 1 Office markets within 15 minute drive'")[0]
tr=c['target_min'] or 1; to=c['target_min_office'] or tr
rows=[]; stats={'any':0}
for m in mk:
    d=dur.get(m['id'],{})
    ok=[t for t,s in d.items() if s is not None and s<=900 and t in tiers]
    n_off=sum(1 for t in ok if tiers[t]['office_tier']==1 and tiers[t]['phase']=='shortlisted')
    n_res=sum(1 for t in ok if tiers[t]['tier']==1 and tiers[t]['phase']=='shortlisted')
    if n_off or n_res: stats['any']+=1
    rv=round(min(100,n_off/tr*100)); ro=round(min(100,n_res/to*100))
    rows.append(f"('{m['id']}','{c['id']}',{rv},{ro},{n_off},'{n_off} T1 Office ≤15 min drive (Res view) · {n_res} T1 Res ≤15 min drive (Office view)','OSRM free-flow drive time between town centre points (router.project-osrm.org); tiers as of 2026-12-14','phase2_t1office',now())")
for i in range(0,len(rows),800):
    sql("INSERT INTO market_research_scores (market_id,criterion_id,value_numeric,value_numeric_office,raw_value,value_text,source,updated_by,updated_at) VALUES "+",".join(rows[i:i+800])+" ON CONFLICT (market_id,criterion_id) DO UPDATE SET value_numeric=EXCLUDED.value_numeric,value_numeric_office=EXCLUDED.value_numeric_office,raw_value=EXCLUDED.raw_value,value_text=EXCLUDED.value_text,source=EXCLUDED.source,updated_by=EXCLUDED.updated_by,updated_at=now()")
print('written',len(rows),'markets with a T1 within 15 min:',stats['any'],'lookups cached:',len(cache))
