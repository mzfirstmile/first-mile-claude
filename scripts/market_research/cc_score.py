import os, openpyxl, json, re, math, urllib.request
WORK=os.environ.get('MR_WORK', os.path.expanduser('~/fm-jobs/market_research'))  # downloads + caches
cfg=open(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','..','config.js')).read()
U=re.search(r"SUPABASE_URL = '([^']+)'",cfg).group(1); K=re.search(r"SUPABASE_KEY = '([^']+)'",cfg).group(1)
def sql(q):
    req=urllib.request.Request(U+'/rest/v1/rpc/exec_sql',data=json.dumps({'query':q}).encode(),headers={'apikey':K,'Authorization':'Bearer '+K,'Content-Type':'application/json'})
    j=json.load(urllib.request.urlopen(req,timeout=90))
    if isinstance(j,dict) and j.get('error'): raise Exception(str(j)[:300])
    return j
wb=openpyxl.load_workbook(os.path.join(WORK,'dl/cc/bf.xlsx'),read_only=True)
rows=[r for r in list(wb['Offices Within 60mi'].iter_rows(values_only=True))[1:] if r[0]]
top50=[(r[3],r[4]) for r in list(wb['Top 50 Cities'].iter_rows(values_only=True))[1:] if r and r[3]]
cache=json.load(open(os.path.join(WORK,'cc_geo_cache.json')))
mk=[];off=0
while True:
    page=sql(f"SELECT id,name,state,latitude,longitude,phase,population FROM market_research_markets WHERE latitude IS NOT NULL ORDER BY id OFFSET {off} LIMIT 1000"); mk+=page
    if len(page)<1000: break
    off+=1000
byname={}
for m in mk: byname.setdefault(m['name'].lower(),[]).append(m)
CITY_LL={'cherry hill, nj':[39.9348,-75.0307],'edison, nj':[40.5187,-74.4121],'encino, ca':[34.1592,-118.5012],'indianapolis, in':[39.7684,-86.1581],'la jolla, ca':[32.8328,-117.2713],'louisville, ky':[38.2527,-85.7585],'nashville, tn':[36.1627,-86.7816],'purchase, ny':[41.0409,-73.7146],'saint paul, mn':[44.9537,-93.09],'weehawken, nj':[40.7695,-74.0204],'westport, ct':[41.1415,-73.3579]}
offices=[]; nogeo=[]
for r in rows:
    ll=cache.get(r[3])
    if not ll:
        c=sorted(byname.get(str(r[2]).lower(),[]),key=lambda m:-(m['population'] or 0))
        if c: ll=[float(c[0]['latitude']),float(c[0]['longitude'])]
    if not ll: ll=CITY_LL.get(str(r[2]).lower())
    if not ll: nogeo.append(r[2]); continue
    offices.append({'sector':'B4' if r[0].startswith('Big Four') else 'WM','tier':r[4],'lat':ll[0],'lng':ll[1]})
print('offices located',len(offices),'unlocated',len(nogeo),sorted(set(nogeo))[:20])
R=3958.8
def d(a,b,c,e):
    p1,p2=math.radians(a),math.radians(c); dl=math.radians(e-b)
    return 2*R*math.asin(math.sqrt(math.sin((p2-p1)/2)**2+math.cos(p1)*math.cos(p2)*math.sin(dl/2)**2))
crit={c['name']:c for c in sql("SELECT id,name,target_min,target_min_office FROM market_research_criteria WHERE category_id=(SELECT id FROM market_research_categories WHERE name='Company Concentrations')")}
print(list(crit))
out=[]
for m in mk:
    la,lo=float(m['latitude']),float(m['longitude'])
    near=[o for o in offices if abs(o['lat']-la)<1.0 and d(la,lo,o['lat'],o['lng'])<=60]
    b4=[o for o in near if o['sector']=='B4']; wm=[o for o in near if o['sector']=='WM']
    b4f=sum(1 for o in b4 if o['tier'] in ('Flagship','Major')); wmf=sum(1 for o in wm if o['tier'] in ('Flagship','Major'))
    far=min(d(la,lo,a,b) for a,b in top50)>60
    if far: continue  # the workbook only lists offices within 60 mi of a top-50 city: no data here, leave CC unscored (category excluded) rather than score 0
    note=' — outside 60 mi of a top-50 city; office list may undercount' if far else ''
    vals={
     'Big Four Offices within 60 mi':(len(b4),f"{len(b4)} Big Four offices within 60 mi"),
     'Big Four Flagship / Major Office within 60 mi':(b4f,f"{b4f} Big Four flagship/major offices within 60 mi"),
     'Wealth Management Offices within 60 mi':(len(wm),f"{len(wm)} wealth-management offices within 60 mi"),
     'Wealth Mgmt Flagship / Major Office within 60 mi':(wmf,f"{wmf} wealth-mgmt flagship/major offices within 60 mi"),
     'Total Tenant-Base Offices within 60 mi':(len(near),f"{len(near)} Big Four + wealth-mgmt offices within 60 mi"),
    }
    for name,(v,t) in vals.items():
        c=crit[name]; tr=c['target_min'] or 1; to=c['target_min_office'] or tr
        out.append((m['id'],c['id'],round(min(100,v/tr*100),1),round(min(100,v/to*100),1),v,t+note))
    div=100 if (b4 and wm) else (50 if (b4 or wm) else 0)
    txt='Both Big Four + Wealth Mgmt' if div==100 else ('Big Four only' if b4 else ('Wealth Mgmt only' if wm else 'Neither within 60 mi'))
    out.append((m['id'],crit['Tenant Sector Diversity']['id'],div,div,2 if div==100 else (1 if div else 0),txt+note))
print('rows',len(out))
src="Big_Four_and_Wealth_Mgmt_Within_60mi.xlsx (Dropbox, 725 offices; Census-geocoded addresses, else city centre) — straight-line 60 mi from the town"
def esc(s): return str(s).replace("'","''")
for i in range(0,len(out),600):
    vals=",".join(f"('{a}','{b}',{c},{e},{f},'{esc(g)}','{esc(src)}','phase2_cc_town',now())" for a,b,c,e,f,g in out[i:i+600])
    sql("INSERT INTO market_research_scores (market_id,criterion_id,value_numeric,value_numeric_office,raw_value,value_text,source,updated_by,updated_at) VALUES "+vals+" ON CONFLICT (market_id,criterion_id) DO UPDATE SET value_numeric=EXCLUDED.value_numeric,value_numeric_office=EXCLUDED.value_numeric_office,raw_value=EXCLUDED.raw_value,value_text=EXCLUDED.value_text,source=EXCLUDED.source,updated_by=EXCLUDED.updated_by,updated_at=now()")
print('written')
