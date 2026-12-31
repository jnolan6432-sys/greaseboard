# Step 2: python3 encode_limits.py ../assets/limits.bin (needs pyarrow). Format is read by Roads.java.
import pyarrow.parquet as pq, struct, math, collections, sys, gzip
DR={'motorway','trunk','primary','secondary','tertiary','unclassified','residential','living_street','unknown'}
t=pq.read_table('/tmp/greaseboard-seg.parquet').to_pylist()
def wkb(b):
    assert b[0] in(0,1); o='<' if b[0] else '>'
    ty,n=struct.unpack(o+'II',b[1:9]); assert ty%1000==2,ty
    v=struct.unpack(o+'%dd'%(2*n),b[9:9+16*n]); return list(zip(v[::2],v[1::2]))
def D(a,b): return math.hypot((a[0]-b[0])*math.cos(math.radians(a[1]))*111320,(a[1]-b[1])*110950)
def simp(p,tol=2.0):
    if len(p)<3:return p
    k=math.cos(math.radians(p[0][1]))*111320
    ax,ay=p[0];dx=(p[-1][0]-ax)*k;dy=(p[-1][1]-ay)*110950;L=dx*dx+dy*dy;m=0;mi=0
    for i in range(1,len(p)-1):
        x=(p[i][0]-ax)*k;y=(p[i][1]-ay)*110950
        u=max(0,min(1,(x*dx+y*dy)/L)) if L else 0
        d=math.hypot(x-u*dx,y-u*dy)
        if d>m:m,mi=d,i
    if m<=tol:return[p[0],p[-1]]
    return simp(p[:mi+1])[:-1]+simp(p[mi:])
sys.setrecursionlimit(5000)
pieces=[];mi=collections.Counter();no=collections.Counter();no65=collections.Counter()
for r in t:
    if r['subtype']!='road' or r['class'] not in DR: continue
    p=wkb(r['geometry']);cum=[0]
    for a,b in zip(p,p[1:]):cum.append(cum[-1]+D(a,b))
    L=cum[-1]
    if L==0:continue
    refs=[(x['network'],x['ref'],x['between'] or [0,1]) for x in r['routes'] or [] if x.get('ref') and x.get('network') in('US:US','US:OR','US:I','US:US:Business')]
    lim=[]
    for s in r['speed_limits'] or []:
        w=s['when'] or {}
        if not s['max_speed'] or w.get('during') or w.get('using') or w.get('recognized') or w.get('vehicle'):continue
        mo=w.get('mode')
        if mo and 'hgv' not in mo: continue
        lim.append((s['between'] or [0,1],bool(mo),w.get('heading'),s['max_speed']['value']))  # a bare number tagged here means mph
    cuts=sorted({0,1}|{x for b,*_ in lim for x in b}|{x for *_,b in refs for x in b})
    for a,b in zip(cuts,cuts[1:]):
        if (b-a)*L<1:continue
        m=(a+b)/2;c={'forward':[0,0],'backward':[0,0]}
        for bt,h,hd,v in lim:
            if bt[0]<=m<=bt[1]:
                for d in([hd] if hd else c): c[d][h]=v
        rf=[(n,x) for n,x,bt in refs if bt[0]<=m<=bt[1]]
        def pt(f):
            s=f*L
            for i in range(1,len(p)):
                if cum[i]>=s-1e-9:
                    u=(s-cum[i-1])/((cum[i]-cum[i-1]) or 1);return(p[i-1][0]+u*(p[i][0]-p[i-1][0]),p[i-1][1]+u*(p[i][1]-p[i-1][1]))
            return p[-1]
        q=[pt(a)]+[p[i] for i in range(len(p)) if a*L<cum[i]<b*L]+[pt(b)]
        name=(r['names'] or {}).get('primary') or ''
        pre={'US:US':'US-','US:OR':'OR-','US:I':'I-','US:US:Business':'US-'}
        ref='/'.join(dict.fromkeys(pre[n]+x+(' Bus' if n.endswith('Business') else '') for n,x in rf))
        for d in c:
            # ORS 811.111: US-97 (US-197 junction south), US-197, US-20 east of Bend: trucks 60 where others get 65
            if c[d][0]==65 and not c[d][1]:
                no65[ref or name]+=(b-a)*L/1609/2
                if set(ref.split('/'))&{'US-97','US-197','US-20'}: c[d][1]=60
        pieces.append((ref or name,c['forward'][0],c['forward'][1],c['backward'][0],c['backward'][1],simp(q)))
        k=ref or r['class'];mi[k]+=(b-a)*L/1609
        if not c['forward'][0]:no[k]+=(b-a)*L/1609
for k,v in mi.most_common(26):print(f'{k:22}{v:8.0f} mi  with limit {100*(1-no[k]/v):.0f}%')
print('65 no hgv',no65.most_common(8))
names={}
out=bytearray()
def vi(n):
    while n>127: out.append(n&127|128);n>>=7
    out.append(n)
zz=lambda n:(n<<1)^(n>>63)
for x in pieces:names.setdefault(x[0],len(names))
out+=b'GBS1';vi(len(names))
for n in names:
    e=n.encode();vi(len(e));out+=e
vi(len(pieces));lx=ly=0
for n,a,b,c,d,q in pieces:
    vi(names[n]);out+=bytes([a,b,c,d]);vi(len(q))
    for x,y in q:
        X,Y=round(x*1e5),round(y*1e5);vi(zz(X-lx));vi(zz(Y-ly));lx,ly=X,Y
open(sys.argv[1],'wb').write(out)
print(len(pieces),sum(len(x[5]) for x in pieces),len(out),len(gzip.compress(bytes(out))))
