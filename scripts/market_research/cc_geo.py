import openpyxl, json, os, time, urllib.request, urllib.parse
WORK=os.environ.get('MR_WORK', os.path.expanduser('~/fm-jobs/market_research'))  # downloads + caches
ws=openpyxl.load_workbook(os.path.join(WORK,'dl/cc/bf.xlsx'),read_only=True)['Offices Within 60mi']
rows=[r for r in list(ws.iter_rows(values_only=True))[1:] if r[0]]
cache=json.load(open(os.path.join(WORK,'cc_geo_cache.json'))) if os.path.exists(os.path.join(WORK,'cc_geo_cache.json')) else {}
def census(addr):
    u='https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?'+urllib.parse.urlencode({'address':addr,'benchmark':'Public_AR_Current','format':'json'})
    try:
        d=json.load(urllib.request.urlopen(u,timeout=30))
        m=d['result']['addressMatches']
        if m: return [m[0]['coordinates']['y'], m[0]['coordinates']['x']]
    except Exception as e: pass
    return None
n=0
for r in rows:
    a=r[3]
    if a in cache: continue
    cache[a]=census(a); n+=1
    if n%50==0: json.dump(cache,open(os.path.join(WORK,'cc_geo_cache.json'),'w')); print(n,flush=True)
json.dump(cache,open(os.path.join(WORK,'cc_geo_cache.json'),'w'))
print('done', sum(1 for r in rows if cache.get(r[3])), 'of', len(rows), 'geocoded by address')
