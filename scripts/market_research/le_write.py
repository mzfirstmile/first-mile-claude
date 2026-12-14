import os, csv, json, re, urllib.request
WORK=os.environ.get('MR_WORK', os.path.expanduser('~/fm-jobs/market_research'))  # downloads + caches
cfg=open(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','..','config.js')).read()
U=re.search(r"SUPABASE_URL = '([^']+)'",cfg).group(1); K=re.search(r"SUPABASE_KEY = '([^']+)'",cfg).group(1)
def sql(q):
    req=urllib.request.Request(U+'/rest/v1/rpc/exec_sql',data=json.dumps({'query':q}).encode(),headers={'apikey':K,'Authorization':'Bearer '+K,'Content-Type':'application/json'})
    j=json.load(urllib.request.urlopen(req,timeout=60))
    if isinstance(j,dict) and j.get('error'): raise Exception(str(j)[:300])
    return j
assign=json.load(open(os.path.join(WORK,'county_assign.json')))
r=csv.reader(open(os.path.join(WORK,'dl/chr/chr2024.csv'),encoding='latin-1')); next(r); next(r)
le={x[2]:(float(x[321]),x[4],x[3]) for x in r if x[321] and x[1]!='000'}
sql("ALTER TABLE market_research_markets ADD COLUMN IF NOT EXISTS county_fips text")
items=list(assign.items())
for i in range(0,len(items),800):
    vals=",".join(f"('{k}'::uuid,'{v}')" for k,v in items[i:i+800])
    sql(f"UPDATE market_research_markets m SET county_fips=v.f FROM (VALUES {vals}) v(id,f) WHERE m.id=v.id AND m.county_fips IS DISTINCT FROM v.f")
print('county_fips written')
cid=sql("SELECT id FROM market_research_criteria WHERE name='Life Expectancy'")[0]['id']
def score(x): return 0.0 if x<=71 else (100.0 if x>=81 else round((x-71)/10*100,1))
rows=[]
for mid,f in items:
    if f not in le: continue
    v,cn,st=le[f]; s=score(v)
    txt=f"{v:.1f} yrs — {cn}, {st} (county, CHR 2024)".replace("'","''")
    rows.append(f"('{mid}','{cid}',{s},{s},{round(v,2)},'{txt}','https://www.countyhealthrankings.org/ (2024 analytic data, v147 life expectancy, county of the town''s centre point)','phase2_le',now())")
for i in range(0,len(rows),500):
    sql("INSERT INTO market_research_scores (market_id,criterion_id,value_numeric,value_numeric_office,raw_value,value_text,source,updated_by,updated_at) VALUES "+",".join(rows[i:i+500])+" ON CONFLICT (market_id,criterion_id) DO UPDATE SET value_numeric=EXCLUDED.value_numeric,value_numeric_office=EXCLUDED.value_numeric_office,raw_value=EXCLUDED.raw_value,value_text=EXCLUDED.value_text,source=EXCLUDED.source,updated_by=EXCLUDED.updated_by,updated_at=now()")
print('LE rows',len(rows))
