# Step 1 of refreshing the limits: Overture Maps road segments (OpenStreetMap data) for Central Oregon.
# Needs pyarrow. Set the release date in `base` to the newest one first.
import pyarrow.dataset as ds, pyarrow.fs as fs, pyarrow.compute as pc, pyarrow.parquet as pq, os, time, sys, re
from concurrent.futures import ThreadPoolExecutor
os.environ.setdefault('AWS_EC2_METADATA_DISABLED','true')
W,S,E,N=-122.1,43.3,-119.9,45.75
s3=fs.S3FileSystem(anonymous=True,region='us-west-2',proxy_options=os.environ.get('HTTPS_PROXY'),tls_ca_file_path=os.environ.get('CA_BUNDLE'))
base='overturemaps-us-west-2/release/2026-12-16.0/theme=transportation/type=segment/'
files=[f.path for f in s3.get_file_info(fs.FileSelector(base))]
print(len(files),flush=True)
cols=['id','subtype','class','names','routes','speed_limits','geometry']
def scan(p):
    f=pq.ParquetFile(p,filesystem=s3); md=f.metadata; out=[]
    idx={md.row_group(0).column(i).path_in_schema:i for i in range(md.num_columns)}
    keep=[]
    for g in range(md.num_row_groups):
        r=md.row_group(g); st=lambda k:r.column(idx['bbox.'+k]).statistics
        if st('xmin').min<=E and st('xmax').max>=W and st('ymin').min<=N and st('ymax').max>=S: keep.append(g)
    if not keep: return None
    t=f.read_row_groups(keep,columns=cols+['bbox'])
    b=t['bbox'].combine_chunks()
    g=lambda k:pc.struct_field(b,k)
    m=pc.and_(pc.and_(pc.less_equal(g('xmin'),E),pc.greater_equal(g('xmax'),W)),pc.and_(pc.less_equal(g('ymin'),N),pc.greater_equal(g('ymax'),S)))
    t=t.filter(m).drop(['bbox']); print(p[-30:],len(keep),t.num_rows,flush=True); return t if t.num_rows else None
import pyarrow as pa
t0=time.time()
with ThreadPoolExecutor(16) as ex: r=[x for x in ex.map(scan,files) if x is not None]
t=pa.concat_tables(r); pq.write_table(t,'/tmp/greaseboard-seg.parquet'); print(t.num_rows,time.time()-t0)
