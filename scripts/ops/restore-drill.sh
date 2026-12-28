#!/usr/bin/env bash
# D-081: retain the original archive; restore only into this linked worktree's recovery instance.
set -euo pipefail
umask 077
exec </dev/null

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)
mode=${1:---help}
private_tmp='' drill_dir='' inspection_owned=false project='' stamp='' medium_archive=''
keep_inspection=false rehearsal=false rehearsal_only=false inspection='' run_config='' inspection_config=''
reason='unexpected command failure' status=FAIL step='' step_started=0
started=$(date -u +%FT%TZ)
revision=$(git -C "$root" rev-parse HEAD 2>/dev/null || printf UNRECORDED)
script_hash=$(sha256sum -- "${BASH_SOURCE[0]}" | cut -d' ' -f1)

fail() { reason=$*; printf 'Error: %s\n' "$reason" >&2; exit 1; }
source "$root/scripts/lib/served-checkout.sh"
usage() {
  printf '%s\n' 'Usage: scripts/ops/restore-drill.sh copy <archive.tar.gz> <medium-directory> [--allow-same-device] [--label <suffix>]' \
    '       scripts/ops/restore-drill.sh prepare' \
    '       scripts/ops/restore-drill.sh drill <archive-on-medium> [--rehearsal] [--keep-inspection] [--skip-app-check]' \
    '       scripts/ops/restore-drill.sh stop-inspection <drill-folder>' \
    '       scripts/ops/restore-drill.sh --help' \
    'Requires Linux Bash, Git, GNU tar/coreutils, Python 3; drill also requires Docker Compose and curl.' \
    "Run heavy work under: flock -w 7200 ${HOME}/tmp/scopesigma-gate.lock <command>" \
    'Cleanup is manual: isolated-dev-env.sh destroy, then delete the retrieved drill folder.'
}

# JSON and archive data are never interpreted by the shell. -I ignores Python startup overrides.
py() { python3 -I - "$@" <<'PY'
import datetime, hashlib, json, os, pathlib, re, shutil, socket, sys, tarfile, urllib.parse, zlib
mode, *a = sys.argv[1:]
class PlainTarInfo(tarfile.TarInfo):
    def _proc_member(self, tar):
        # Reject extension headers before tarfile reads their payload internally.
        assert self.type in (tarfile.REGTYPE, tarfile.AREGTYPE), 'only plain regular files allowed'
        return super()._proc_member(tar)
def load(p):
    with open(p) as f: return json.load(f)
def save(p, v):
    with open(p, 'x') as f: json.dump(v, f, indent=2); f.write('\n')
def sha(p):
    h=hashlib.sha256()
    with open(p,'rb') as f:
        for b in iter(lambda:f.read(1024*1024),b''): h.update(b)
    return h.hexdigest()
def artifact(p): return dict(filename=os.path.basename(p), bytes=os.stat(p).st_size, sha256=sha(p))
def recovery_url(value):
    assert '?' not in value and '#' not in value, 'database URL query strings/fragments are forbidden'
    u=urllib.parse.urlsplit(value)
    assert u.scheme in ('postgres','postgresql') and u.hostname=='recovery-postgres' and (u.port or 5432)==5432 and u.username, 'non-recovery database host/port'
    return u
def result_label(status,only,retained,health):
    if status!='PASS': return 'DRILL FAIL'
    if not retained or health!='PASS': return 'DRILL PASS (AUTOMATED ONLY — human browser check not done; not L-5 evidence)'
    if only: return 'DRILL PASS (REHEARSAL ONLY — not L-5 evidence)'
    return 'DRILL PASS'
def medium_records(p):
    p=pathlib.Path(p)
    assert re.fullmatch(r'scopesigma-d081-[A-Za-z0-9_.-]+',p.parent.name), 'archive must be inside a scopesigma-d081-* copy directory'
    paths=[p.parent/'SHA256SUMS',p.parent/'copy-record.json']
    for f in paths: assert f.is_file() and not f.is_symlink(), f.name+' must be a regular non-symlink file'
    entries={}
    for line in paths[0].read_text().splitlines():
        match=re.fullmatch(r'([0-9a-f]{64}) [ *]([A-Za-z0-9][A-Za-z0-9_.-]*)',line)
        assert match and match[2] not in entries, 'invalid or duplicate SHA256SUMS entry'
        entries[match[2]]=match[1]
    r=load(paths[1]); assert r['status']=='PASS', 'copy-record status must be PASS'
    assert type(r['sameDevice']) is bool and type(r['rehearsalOnly']) is bool, 'copy-record flags missing'
    return entries,r
def now(): return datetime.datetime.now(datetime.timezone.utc).isoformat()
try:
    if mode == 'exclusive-copy':
        with open(a[0],'rb') as source, open(a[1],'xb') as destination:
            shutil.copyfileobj(source,destination)
    elif mode == 'extract':
        class SingleGzipReader:
            # A gzip member is one stream. Reject concatenation/trailing bytes,
            # and let zlib verify the trailer/CRC without unbounded decompression.
            def __init__(self, raw):
                self.raw=raw; self.decoder=zlib.decompressobj(31); self.pending=b''; self.finished=False
            def read(self, size):
                output=bytearray()
                while len(output)<size and not self.finished:
                    if not self.pending:
                        self.pending=self.raw.read(64*1024)
                        assert self.pending, 'truncated gzip stream'
                    output.extend(self.decoder.decompress(self.pending,size-len(output)))
                    self.pending=self.decoder.unconsumed_tail
                    if self.decoder.eof:
                        assert not self.decoder.unused_data and not self.raw.read(1), 'concatenated gzip members or trailing compressed data refused'
                        self.finished=True
                return bytes(output)
        available=shutil.disk_usage(a[1]).free - 2 * 1024**3
        declared=written=0; names=[]
        with open(a[0],'rb') as raw, tarfile.open(fileobj=SingleGzipReader(raw), mode='r|', tarinfo=PlainTarInfo) as t:
            for index in range(2):
                e=t.next()
                assert e is not None, 'archive must have exactly two entries'
                assert e.isfile() and not e.linkname and not e.pax_headers and e.size>=0, 'only plain regular files allowed'
                n=e.name
                assert re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]*',n) and '..' not in n, 'unsafe archive name'
                assert n not in names and (n.endswith('.dump') or n.endswith('.dump.json')), 'dump and metadata pair required'
                if n.endswith('.dump.json'): assert e.size<=16*1024**2, 'metadata member exceeds 16 MiB limit'
                declared+=e.size
                assert declared<=available, 'archive sizes exceed extraction free space minus 2 GiB reserve'
                names.append(n)
                source=t.extractfile(e)
                assert source is not None, 'regular member payload required'
                # Never preserve archive permissions/owners or overwrite a file/symlink.
                fd=os.open(os.path.join(a[1],n),os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
                with source, os.fdopen(fd,'wb') as destination:
                    remaining=e.size
                    while remaining:
                        chunk=source.read(min(64*1024,remaining))
                        assert chunk, 'truncated archive payload'
                        remaining-=len(chunk); written+=len(chunk)
                        assert written<=declared and written<=available, 'archive payload exceeds extraction byte limit'
                        destination.write(chunk)
            dumps=[n for n in names if n.endswith('.dump')]
            assert len(dumps)==1 and sorted(names)==sorted([dumps[0],dumps[0]+'.json']), 'dump and metadata pair required'
            # Do not call TarFile.next(): it can treat a corrupt header as EOF.
            # Drain its own buffered stream, including the last member's padding,
            # to validate every byte and the gzip trailer with the same parser.
            padding=(-e.size)%512
            assert t.fileobj.read(padding)==b'\0'*padding, 'non-zero member padding'
            tail=0
            while True:
                chunk=t.fileobj.read(64*1024)
                if not chunk: break
                assert not chunk.strip(b'\0'), 'archive must have exactly two entries (third member refused or trailing non-zero data)'
                tail+=len(chunk)
                # Two end blocks can spill into one more 10240-byte GNU tar record: 21 blocks.
                assert tail<=10752, 'excessive archive end padding'
            assert tail>=1024 and tail%512==0, 'missing or truncated archive end markers'
            print(dumps[0])
    elif mode == 'archive':
        folder,dump=a; p=os.path.join(folder,dump); m=load(p+'.json')
        assert m['status']=='COMPLETE', 'metadata status must be COMPLETE'
        assert m['backup']['filename']==dump, 'metadata filename mismatch'
        assert type(m['backup']['bytes']) is int and m['backup']['bytes']==os.stat(p).st_size, 'metadata bytes mismatch'
        assert m['backup']['sha256']==sha(p), 'metadata sha256 mismatch'
    elif mode == 'copy-record':
        source,dest,folder,dump,same,started,revision,script_hash,label=a
        assert sha(source)==sha(dest), 'source archive changed during copy'
        save(os.path.join(os.path.dirname(dest),'copy-record.json'), dict(status='PASS',startedAt=started,completedAt=now(),
            source=source,destination=dest,copyLabel=label or None,sameDevice=same=='true',rehearsalOnly=same=='true',scriptRevision=revision,
            scriptSha256=script_hash,archive=artifact(dest),dump=artifact(os.path.join(folder,dump)),metadata=artifact(os.path.join(folder,dump+'.json'))))
    elif mode == 'sums':
        p,root,rehearsal=a; entries,r=medium_records(p)
        assert entries.get(os.path.basename(p))==sha(p), 'SHA256SUMS archive mismatch or missing archive entry'
        assert r['archive']==artifact(p), 'copy-record archive hash/size/name mismatch'
        same=os.stat(p).st_dev==os.stat(root).st_dev
        only=rehearsal=='true' or r['sameDevice'] or r['rehearsalOnly'] or same
        assert not only or rehearsal=='true', 'same-device/rehearsal copy requires --rehearsal; not L-5 evidence'
        print('true' if only else 'false')
    elif mode == 'sums-pair':
        archive,folder,dump,out,root=a; entries,r=medium_records(archive)
        expected={os.path.basename(archive):artifact(archive),dump:artifact(os.path.join(folder,dump)),dump+'.json':artifact(os.path.join(folder,dump+'.json'))}
        assert set(entries)==set(expected), 'SHA256SUMS must contain exactly archive, dump and metadata'
        for key,name in [('archive',os.path.basename(archive)),('dump',dump),('metadata',dump+'.json')]:
            assert entries[name]==expected[name]['sha256'], 'SHA256SUMS '+key+' mismatch'
            assert r[key]==expected[name], 'copy-record '+key+' hash/size/name mismatch'
        save(out,dict(checksums=dict(archive='PASS',dump='PASS',metadata='PASS'),sameDevice=r['sameDevice'] or os.stat(archive).st_dev==os.stat(root).st_dev,rehearsalOnly=r['rehearsalOnly'],copyRecord=r))
    elif mode == 'config':
        c=load(a[0]); project=a[1]; services=c['services']; e=services['recovery-operations']['environment']
        assert c['name']==project, 'resolved project mismatch'
        for key in ['DATABASE_ADMIN_URL','APPLICATION_DATABASE_URL']:
            recovery_url(e[key])
        assert urllib.parse.unquote(recovery_url(e['APPLICATION_DATABASE_URL']).username)!=urllib.parse.unquote(recovery_url(e['DATABASE_ADMIN_URL']).username), 'app role must differ from admin'
        assert all(services[n]['image']==project+'-operations:local' for n in ['operations','recovery-operations']), 'non-isolated operations image'
        recovery=services['recovery-postgres']
        assert not recovery.get('ports') and not recovery.get('container_name'), 'recovery must have no published ports/container override'
        volumes=c.get('volumes',{})
        mounts=recovery.get('volumes',[])
        assert len(mounts)==1 and mounts[0]['type']=='volume' and mounts[0]['target']=='/var/lib/postgresql', 'recovery requires exactly its PostgreSQL volume at /var/lib/postgresql'
        v=volumes[mounts[0]['source']]
        assert not v.get('external') and not v.get('driver_opts') and v.get('driver','local')=='local' and v['name']==project+'_scopesigma_recovery_postgres19_data', 'wrong recovery volume name or ownership'
        working=services['postgres'].get('volumes',[])
        assert working, 'working PostgreSQL volume configuration missing'
        for w in working:
            assert w['source']!=mounts[0]['source'], 'recovery volume overlaps working PostgreSQL volume'
            if w['type']=='volume': assert volumes[w['source']]['name']!=v['name'], 'recovery volume aliases working PostgreSQL volume'
        assert not services['recovery-operations'].get('container_name'), 'operations container override'
        assert (services['pilot'].get('image') or project+'-pilot') in (project+'-pilot',project+'-pilot:latest'), 'non-isolated pilot image'
    elif mode == 'container':
        c=load(a[0]); project,root=a[1:3]; labels=c['Config']['Labels']
        assert labels.get('com.docker.compose.project')==project, 'recovery container project label mismatch'
        assert labels.get('com.docker.compose.project.working_dir')==root, 'recovery container working_dir mismatch'
        mounts=c['Mounts']
        assert len(mounts)==1 and mounts[0]['Type']=='volume' and mounts[0]['Name']==project+'_scopesigma_recovery_postgres19_data' and mounts[0]['Destination']=='/var/lib/postgresql', 'existing recovery container mounts mismatch'
    elif mode == 'inspection-identity':
        c=load(a[0]); labels=c['Config']['Labels']; project,root,stamp=a[1:4]
        assert labels.get('com.docker.compose.project')==project and labels.get('com.docker.compose.project.working_dir')==root and labels.get('scopesigma.d081.drill')==stamp, 'inspection container ownership mismatch'
        if len(a)>4 and a[4]: assert c['Id']==a[4], 'inspection container identity changed'
        print(c['Id'])
    elif mode == 'stop-record':
        folder,root,project=a; p=pathlib.Path(folder)
        assert p.parent==pathlib.Path(root)/'reports/private/backups' and re.fullmatch(r'd081-drill-[a-z0-9_]+',p.name), 'invalid drill folder'
        f=p/'drill-record.json'; assert f.is_file() and not f.is_symlink(), 'drill record missing'
        r=load(f); i=r['inspection']; assert isinstance(i['id'],str) and i['id'] and isinstance(i['stamp'],str) and i['stamp']==p.name.removeprefix('d081-drill-'), 'missing or inconsistent inspection identity'
        assert i['kept'] and i['container']==project+'-d081-inspect' and i['workingDir']==root, 'record does not own a kept inspection'
        print(i['container']); print(i['stamp']); print(i['id'])
    elif mode == 'run-config':
        source,dest,project=a; c=load(source)
        for name,service in c['services'].items():
            if 'build' in service:
                service['image']=service.get('image') or project+'-'+name+':latest'
                assert service['image'].startswith(project+'-'), 'non-isolated build image'
                service.pop('build')
        c['services']['recovery-operations']['image']=project+'-operations:local'
        c['services']['pilot']['image']=project+'-pilot:latest'
        save(dest,c); os.chmod(dest,0o600)
    elif mode == 'label':
        print(result_label(a[0],a[1]=='true',a[2]=='true',a[3]))
    elif mode == 'compose':
        root,project,config,target,receipt,run_config,*args=a
        env={'PATH':os.environ['PATH'],'HOME':os.environ.get('HOME','/tmp'),'DOCKER_CONTEXT':'default'}
        if config:
            u=recovery_url(load(config)['services']['recovery-operations']['environment']['APPLICATION_DATABASE_URL'])
            r=load(receipt); assert urllib.parse.unquote(u.username)==r['applicationRole']['name'] and r['applicationRole']['verified'] is True, 'receipt app role mismatch'
            value=urllib.parse.urlunsplit(u._replace(path='/'+target)); recovery_url(value)
            env['DATABASE_URL']=value
        os.dup2(os.open(os.devnull,os.O_RDONLY),0)
        files=['-f',run_config] if run_config else ['-f',root+'/compose.yaml','-f',root+'/compose.isolated.yaml','-f',root+'/compose.pilot.yaml']
        os.execvpe('docker',['docker','compose','--project-directory',root,'--env-file',root+'/.env','--project-name',project,*files,*args],env)
    elif mode == 'port':
        # docker ps covers published-but-not-listening bindings; bind covers host listeners.
        published=pathlib.Path(a[0]).read_text()
        for port in range(3400,3500):
            if any(int(lo)<=port<=int(hi or lo) for lo,hi in re.findall(r':(\d+)(?:-(\d+))?->',published)): continue
            try:
                with socket.socket() as s: s.bind(('0.0.0.0',port))
                with socket.socket(socket.AF_INET6) as s: s.bind(('::',port))
            except OSError: continue
            print(port); break
        else: raise AssertionError('no free inspection port in 3400–3499')
    elif mode == 'receipt':
        text=pathlib.Path(a[0]).read_text(); decoder=json.JSONDecoder(); r=None
        for match in re.finditer(r'(?m)^\{', text):
            try: candidate,_=decoder.raw_decode(text[match.start():])
            except ValueError: continue
            if isinstance(candidate,dict) and 'receiptPath' in candidate: r=candidate
        assert r and r['status']=='PASS', 'restore did not return PASS receipt'
        assert r['target']['host']=='recovery-postgres' and r['target']['databaseName']==a[1] and r['target']['port']==5432, 'receipt destination mismatch'
        assert r['backup']['sha256']==a[2], 'receipt backup checksum mismatch'
        assert r['applicationRole']['verified'] is True, 'restricted role not verified'
        expected=recovery_url(load(a[6])['services']['recovery-operations']['environment']['APPLICATION_DATABASE_URL'])
        assert r['applicationRole']['name']==urllib.parse.unquote(expected.username), 'receipt app role mismatch'
        p=pathlib.PurePosixPath(r['receiptPath']); assert p.parent==pathlib.PurePosixPath('/backups')/a[3] and p.name.startswith(a[4]+'.restore-') and p.suffix=='.json', 'receipt path outside drill folder'
        host=os.path.join(a[5],p.name); assert os.path.isfile(host) and not os.path.islink(host), 'receipt file missing'
        saved=load(host); assert saved=={k:v for k,v in r.items() if k!='receiptPath'}, 'receipt file differs from restore result'
        save(os.path.join(a[5],'receipt-result.json'),r); print(host)
    elif mode == 'sql':
        m=load(a[0]); tables=m['manifest']['tables']; assert tables, 'manifest table counts missing'
        def ident(s): return '"'+s.replace('"','""')+'"'
        parts=["select json_build_object('schema',"+"'"+t['schema'].replace("'","''")+"','name','"+t['name'].replace("'","''")+"','rowCount',count(*)) from "+ident(t['schema'])+'.'+ident(t['name']) for t in tables]
        print('BEGIN READ ONLY;\n'+ ';\n'.join(parts)+';\nCOMMIT;')
    elif mode == 'counts':
        expected=load(a[0])['manifest']['tables']
        actual=[json.loads(line) for line in pathlib.Path(a[1]).read_text().splitlines() if line.startswith('{')]
        key=lambda t:(t['schema'],t['name'])
        assert sorted(actual,key=key)==sorted([{k:t[k] for k in ('schema','name','rowCount')} for t in expected],key=key), 'restored table counts differ from manifest'
        save(a[2],actual)
        print('Table                                      Rows')
        for t in actual: print(f"{t['schema']+'.'+t['name']:<42} {t['rowCount']}")
    elif mode == 'app-url':
        e=load(a[0])['services']['recovery-operations']['environment']; u=recovery_url(e['APPLICATION_DATABASE_URL'])
        r=load(a[2]); assert urllib.parse.unquote(u.username)==r['applicationRole']['name'], 'receipt app role mismatch'
        print(urllib.parse.urlunsplit(u._replace(path='/'+a[1])))
    elif mode == 'projects':
        actual=load(a[0]); expected=load(a[1]); assert isinstance(actual,list) and len(actual)==len(expected), 'project route count mismatch (route includes hidden projects)'
        assert sorted((p['code'],p['changeSequence']) for p in actual)==sorted((p['code'],p['change_sequence']) for p in expected), 'project route sequences mismatch'
    elif mode == 'finalize':
        folder,medium,target,started,status,reason,revision,script_hash,health,port,rehearsal,kept,container,stamp,container_id,root=a
        p=pathlib.Path(folder); artifacts={}
        for f in p.iterdir():
            if f.name.endswith(('.tar.gz','.dump','.dump.json')): artifacts[f.name]=artifact(str(f))
        times=[json.loads(line) for line in (p/'steps.jsonl').read_text().splitlines()] if (p/'steps.jsonl').exists() else []
        errors=[]
        def evidence(name):
            if not (p/name).exists(): return None
            try: return load(p/name)
            except (ValueError,OSError): errors.append(name+' incomplete; raw output retained'); return None
        projects=evidence('projects.json'); counts=evidence('counts.json'); receipt=evidence('receipt-result.json'); provenance=evidence('medium-provenance.json')
        if status=='PASS':
            assert not errors and projects is not None and counts is not None and receipt is not None and provenance is not None, 'required local evidence missing or incomplete'
            assert receipt['status']=='PASS' and (p/pathlib.PurePosixPath(receipt['receiptPath']).name).is_file(), 'local receipt missing'
            if health=='PASS': assert evidence('app-projects.json') is not None, 'inspection project evidence missing'
        only=rehearsal=='true'; retained=kept=='true' and status=='PASS' and bool(container_id)
        label=result_label(status,only,retained,health)
        r=dict(status=status,reason=reason if status!='PASS' else None,startedAt=started,completedAt=now(),sourceArchive=medium,
            target=dict(host='recovery-postgres',databaseName=target),scriptRevision=revision,scriptSha256=script_hash,
            artifacts=artifacts,steps=times,health=health,inspectionPort=port or None,
            projects=projects,counts=counts,receipt=receipt,checksums=provenance['checksums'] if provenance else None,
            sameDevice=provenance['sameDevice'] if provenance else None,rehearsalOnly=only,resultLabel=label,
            humanCheck='PENDING' if retained else 'NOT_PERFORMED',
            inspection=dict(kept=retained,container=container or None,stamp=stamp,id=container_id or None,workingDir=root),
            evidenceErrors=errors,timingScope='through local evidence; publication excluded',totalSeconds=(datetime.datetime.now(datetime.timezone.utc)-datetime.datetime.fromisoformat(started.replace('Z','+00:00'))).total_seconds())
        def summary(value):
            return (value['resultLabel']+'\nHuman browser check: '+value['humanCheck']+'\nStarted: '+started+
                '\nCompleted: '+value['completedAt']+'\nTarget: '+target+' on recovery-postgres\nApp check: '+health+'\n'+
                ''.join(t['step']+': '+str(t['seconds'])+' s\n' for t in times)+
                'Checksums: '+str(value['checksums'])+'\nSame-device: '+str(value['sameDevice'])+
                '\nRehearsal only: '+str(only)+'\n'+('Reason: '+str(value['reason'])+'\n' if value['reason'] else ''))
        local_summary=p/'summary.txt'; local_record=p/'drill-record.json'; medium_dir=pathlib.Path(medium).parent
        medium_summary=medium_dir/('drill-summary-'+stamp+'.txt'); medium_record=medium_dir/('drill-record-'+stamp+'.json')
        # Each output is exclusively reserved as IN PROGRESS, then fsynced. There are
        # no PASS summaries/records during preparation, including under temporary names.
        owned={}; staged=[]
        def fsync_dir(directory):
            fd=os.open(directory,os.O_RDONLY)
            try: os.fsync(fd)
            finally: os.close(fd)
        def write_output(path,data,kind,exclusive=True):
            with open(path,'x' if exclusive else 'w') as f:
                if exclusive: owned[path]=kind
                f.write(data); f.flush(); os.fsync(f.fileno())
        def payload(value,kind): return summary(value) if kind=='summary' else json.dumps(value,indent=2)+'\n'
        pending=dict(r,status='IN_PROGRESS',resultLabel='IN PROGRESS',reason='finalization pending')
        try:
            # Reserve final names too: a final-name creation failure precedes any PASS.
            for path,kind in [(local_record,'record'),(local_summary,'summary'),(medium_record,'record'),(medium_summary,'summary')]:
                stage=path.with_name(path.name+'.pending')
                write_output(stage,payload(pending,kind),kind); staged.append((stage,path,kind))
                write_output(path,payload(pending,kind),kind)
            if status=='PASS':
                receipt_source=p/pathlib.PurePosixPath(receipt['receiptPath']).name
                with open(receipt_source,'rb') as src, open(medium_dir/('restore-receipt-'+stamp+'.json'),'xb') as dst:
                    shutil.copyfileobj(src,dst); dst.flush(); os.fsync(dst.fileno())
            fsync_dir(p); fsync_dir(medium_dir)
            # All evidence, fsyncs and final-name reservations succeeded. This is the
            # final commit phase; any error downgrades every owned output to FAIL.
            for stage,final,kind in staged:
                write_output(stage,payload(r,kind),kind,False)
            for stage,final,kind in staged:
                os.replace(stage,final); owned.pop(stage,None)
            fsync_dir(p); fsync_dir(medium_dir)
        except Exception:
            failed=dict(r,status='FAIL',resultLabel='DRILL FAIL',reason='evidence finalization failed')
            # Preserve FAIL summaries/records even if the failure came before the final
            # record existed. Existing foreign paths are never overwritten.
            for path,kind in [(local_summary,'summary'),(local_record,'record'),(medium_summary,'summary'),(medium_record,'record')]:
                if not os.path.lexists(path):
                    try: write_output(path,payload(failed,kind),kind)
                    except OSError: pass
            for path,kind in list(owned.items()):
                try: write_output(path,payload(failed,kind),kind,False)
                except OSError: pass
            raise AssertionError('evidence finalization failed; retained owned summaries/records are FAIL')
    elif mode == 'step':
        with open(a[0],'a') as f: f.write(json.dumps(dict(step=a[1],seconds=int(a[2]),completedAt=now()))+'\n')
except Exception as e:
    # Values from resolved Compose configuration may contain passwords: never echo them.
    print('Validation failed: '+(str(e) if isinstance(e,AssertionError) else mode+' input invalid'),file=sys.stderr)
    sys.exit(1)
PY
}

compose() {
  py compose "$root" "$project" "${inspection_config:-}" "${target:-}" "${receipt:-}" "$run_config" "$@" </dev/null
}
docker_clean() { env -i PATH="$PATH" HOME="${HOME:-/tmp}" DOCKER_CONTEXT=default docker "$@" </dev/null; }
inspect_owned() {
  local candidate_id
  docker_clean inspect --format '{{json .}}' "$inspection" > "$private_tmp/inspection.json" || return 1
  candidate_id=$(py inspection-identity "$private_tmp/inspection.json" "$project" "$root" "$stamp" "${inspection_id:-}") || return 1
  inspection_id=$candidate_id
}
cleanup_inspection() {
  if "$inspection_owned"; then
    if [[ -z "${inspection_id:-}" ]]; then
      local existing_inspection
      existing_inspection=$(docker_clean ps -a -q --no-trunc --filter "name=^/${inspection}$") || return 1
      if [[ -z "$existing_inspection" ]]; then
        inspection_owned=false
        return 0
      fi
    fi
    inspect_owned || return 1
    docker_clean rm -f -- "$inspection_id" >/dev/null || return 1
    inspection_owned=false
  fi
}
verify_recovery_container() {
  docker_clean inspect --format '{{json .}}' "$1" > "$private_tmp/recovery-container.json" || fail 'Cannot inspect recovery container.'
  py container "$private_tmp/recovery-container.json" "$project" "$root" || fail 'Recovery container ownership/mount guard failed.'
}
live_guards() {
    ! is_served_checkout "$root" || fail 'The served checkout cannot run restore tooling.'
    cd -- "$root"
    git_dir=$(git rev-parse --path-format=absolute --git-dir)
    common_dir=$(git rev-parse --path-format=absolute --git-common-dir)
    [[ "$(realpath -e -- "$git_dir")" != "$(realpath -e -- "$common_dir")" ]] || fail 'A linked Git worktree is required; refusing main checkout.'
    [[ "$(git rev-parse --show-toplevel)" == "$root" ]] || fail 'Script must live inside its linked worktree.'
    [[ -f .env && ! -L .env ]] || fail '.env must be a regular non-symlink file.'
    grep -Fxq '# scopesigma-isolated-dev-env' .env || fail '.env has no isolated-development marker.'
    while IFS='=' read -r key _; do
      case "$key" in COMPOSE_*|DOCKER_HOST|DOCKER_CONTEXT) fail "Unset inherited $key before restore tooling." ;; esac
    done < <(env)
    worktree=$(basename -- "$root" | LC_ALL=C tr '[:upper:]' '[:lower:]' | LC_ALL=C sed -E 's/[^a-z0-9]+/-/g; s/^-+//; s/-+$//')
    project="scopesigma-dev-$worktree"
    env_value() { awk -v key="$1" 'index($0,key "=")==1 {print substr($0,length(key)+2)}' .env; }
    [[ "$(env_value COMPOSE_PROJECT_NAME)" == "$project" && "$project" != scopesigma-site* && "$project" != scopesigma-site* ]] || fail 'Unexpected or live Compose project name.'
    [[ "$(env_value SCOPESIGMA_PORT)" =~ ^34[0-9]{2}$ ]] || fail 'Port must be in 3400–3499, never 3000.'
    "$root/scripts/isolated-dev-env.sh" check >/dev/null || fail 'Isolated environment check failed.'
    private_tmp=$(mktemp -d)
    compose --profile recovery --profile pilot --profile tools config --format json > "$private_tmp/compose.json"
    py config "$private_tmp/compose.json" "$project" || fail 'Resolved Compose recovery guards failed.'
    existing_recovery=$(compose ps -a -q recovery-postgres)
    [[ -z "$existing_recovery" ]] || verify_recovery_container "$existing_recovery"
    if [[ "$mode" != stop-inspection ]]; then
      docker_clean ps --format '{{.Ports}}' > "$private_tmp/ports"
      port=$(py port "$private_tmp/ports") || fail 'No safe free inspection port.'
      [[ "$port" =~ ^34[0-9]{2}$ ]] || fail 'Invalid inspection port.'
    fi
}
finish() {
  local code=$?
  trap - EXIT
  if ! "$keep_inspection" || [[ "$status" != PASS ]] || (( code != 0 )); then
    if ! cleanup_inspection; then status=FAIL; reason="$reason; inspection cleanup failed"; code=1; fi
  fi
  if [[ "$mode" == drill ]]; then
    if [[ -n "$drill_dir" ]]; then
      if [[ -n "$step" ]]; then py step "$drill_dir/steps.jsonl" "$step (interrupted)" "$((SECONDS-step_started))" || true; fi
      (( code == 0 )) || status=FAIL
      if ! py finalize "$drill_dir" "$medium_archive" "${target:-}" "$started" "$status" "$reason" "$revision" "$script_hash" "${health:-NOT_RUN}" "${port:-}" "$rehearsal_only" "$keep_inspection" "$inspection" "$stamp" "${inspection_id:-}" "$root"; then
        code=1; status=FAIL; reason='evidence finalization failed; check retained FAIL summaries/records'
      fi
      printf 'Evidence: %s\n' "$drill_dir"
    fi
    if (( code == 0 )) && [[ "$status" == PASS ]]; then
      if "$keep_inspection"; then
        printf 'Human browser check: PENDING\nInspection URL: http://127.0.0.1:%s\nStop command: %q stop-inspection %q\n' "$port" "$root/scripts/ops/restore-drill.sh" "$drill_dir"
      fi
      py label "$status" "$rehearsal_only" "$keep_inspection" "${health:-NOT_RUN}"
    else
      cleanup_inspection || true
      printf 'DRILL FAIL: %s\n' "$reason"; code=1
    fi
  elif [[ "$mode" == copy && "$code" != 0 ]]; then printf 'COPY FAIL: %s\n' "$reason"; fi
  [[ -z "$private_tmp" ]] || rm -rf -- "$private_tmp"
  exit "$code"
}
trap finish EXIT
trap 'reason="interrupted"; exit 130' INT TERM
# O_EXCL refuses every existing destination, including symlinks and special files.
exclusive_copy() { py exclusive-copy "$1" "$2"; }
hash() { sha256sum -- "$1" | cut -d' ' -f1; }
archive_checks() {
  local archive=$1 folder=$2
  [[ -f "$archive" && ! -L "$archive" ]] || fail 'Archive must be a regular non-symlink file.'
  dump=$(py extract "$archive" "$folder") || fail 'Unsafe archive entries.'
  py archive "$folder" "$dump" || fail 'Archive metadata verification failed.'
}
begin_step() { step=$1; step_started=$SECONDS; printf 'Step: %s\n' "$step"; }
end_step() { py step "$drill_dir/steps.jsonl" "$step" "$((SECONDS-step_started))"; printf '%s: %s s\n' "$step" "$((SECONDS-step_started))"; step=''; }

case "$mode" in
  --help|-h) usage; exit 0 ;;
  copy)
    [[ $# -ge 3 ]] || fail 'See --help for copy arguments.'
    source_archive=$2 medium=$3 allow_same=false label=''; shift 3
    while (( $# )); do
      case "$1" in
        --allow-same-device) allow_same=true; shift ;;
        --label) [[ $# -ge 2 && "$2" =~ ^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$ ]] || fail 'Use a simple --label suffix (1–48 letters, digits, underscores or hyphens).'; label=$2; shift 2 ;;
        *) fail 'Unknown copy option (see --help).' ;;
      esac
    done
    [[ -f "$source_archive" && ! -L "$source_archive" ]] || fail 'Archive must be a regular non-symlink file.'
    source_archive=$(realpath -e -- "$source_archive")
    [[ "$source_archive" == *.tar.gz ]] || fail 'Archive must end in .tar.gz.'
    [[ -d "$medium" && -w "$medium" ]] || fail 'Medium must be an existing writable directory.'
    medium=$(realpath -e -- "$medium")
    [[ "$medium" != "$root" && "$medium" != "$root/"* ]] && ! is_served_checkout "$medium" ||
      fail 'Medium must be outside the worktree and served checkout.'
    same=false
    if [[ "$(stat -c %d -- "$medium")" == "$(stat -c %d -- "$source_archive")" || "$(stat -c %d -- "$medium")" == "$(stat -c %d -- "$root")" ]]; then
      "$allow_same" || fail 'Same filesystem device: a same-host copy is not off-device protection (D-081). --allow-same-device is for rehearsals only.'
      same=true
      printf 'REHEARSAL ONLY: same-device copy; D-081 off-device requirement remains open.\n'
    fi
    original_hash=$(hash "$source_archive")
    for directory in "$root/reports" "$root/reports/private"; do
      [[ ! -L "$directory" ]] || fail 'Refusing symlink in private extraction path.'
      mkdir -p -- "$directory"
    done
    (cd "$root" && git check-ignore -q reports/private/) || fail 'reports/private must be gitignored.'
    private_tmp=$(mktemp -d "$root/reports/private/d081-copy.XXXXXX")
    archive_checks "$source_archive" "$private_tmp"
    stem=$(basename -- "$source_archive" .tar.gz)
    [[ "$stem" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*$ && "$stem" != *..* ]] || fail 'Unsafe archive filename.'
    destination="$medium/scopesigma-d081-$stem${label:+-$label}"
    mkdir -- "$destination" || fail 'Destination already exists or cannot be created; never reuse it.'
    exclusive_copy "$source_archive" "$destination/$(basename -- "$source_archive")"
    sync
    [[ "$(hash "$destination/$(basename -- "$source_archive")")" == "$original_hash" ]] || fail 'Copied archive checksum mismatch.'
    [[ "$(hash "$source_archive")" == "$original_hash" ]] || fail 'Source archive changed during copy.'
    { printf '%s  %s\n' "$original_hash" "$(basename -- "$source_archive")";
      # Pair hashes describe the contents of the archive (not loose files on the medium).
      (cd -- "$private_tmp" && sha256sum -- "$dump" "$dump.json");
    } > "$destination/SHA256SUMS"
    py copy-record "$source_archive" "$destination/$(basename -- "$source_archive")" "$private_tmp" "$dump" "$same" "$started" "$revision" "$script_hash" "$label"
    sync
    printf 'COPY PASS\nArchive on medium: %s\n' "$destination/$(basename -- "$source_archive")"
    ;;
  prepare)
    [[ $# -eq 1 ]] || fail 'prepare takes no options.'
    live_guards
    compose --profile tools build operations
    compose --profile pilot build pilot
    printf 'PREPARE PASS\nOperations image: %s-operations:local\nInspection image: %s-pilot:latest\n' "$project" "$project"
    ;;
  stop-inspection)
    [[ $# -eq 2 ]] || fail 'stop-inspection requires the printed drill folder.'
    live_guards
    folder=$(realpath -e -- "$2")
    mapfile -t identity < <(py stop-record "$folder" "$root" "$project")
    [[ ${#identity[@]} -eq 3 ]] || fail 'Cannot load inspection ownership record.'
    inspection=${identity[0]} stamp=${identity[1]} inspection_id=${identity[2]} inspection_owned=true
    cleanup_inspection || fail 'Inspection ownership check/removal failed.'
    printf 'STOP INSPECTION PASS: %s\nHuman check outcome must be recorded privately with L-5 evidence.\n' "$inspection"
    ;;
  drill)
    [[ $# -ge 2 ]] || fail 'See --help for drill arguments.'
    medium_archive=$2; shift 2
    skip_app=false
    while (( $# )); do
      case "$1" in
        --skip-app-check) skip_app=true ;;
        --rehearsal) rehearsal=true ;;
        --keep-inspection) keep_inspection=true ;;
        *) fail 'Unknown drill option (see --help).' ;;
      esac
      shift
    done
    if "$skip_app" && "$keep_inspection"; then fail '--keep-inspection requires the app check.'; fi
    live_guards
    for image in "$project-operations:local" "$project-pilot:latest"; do
      docker_clean image inspect "$image" >/dev/null 2>&1 || fail 'Required drill image missing; run prepare first.'
    done
    py run-config "$private_tmp/compose.json" "$private_tmp/run.json" "$project" || fail 'Cannot prepare private no-build runtime config.'
    py config "$private_tmp/run.json" "$project" || fail 'Private runtime config guards failed.'
    run_config="$private_tmp/run.json"
    [[ -f "$medium_archive" && ! -L "$medium_archive" ]] || fail 'Archive must be a regular non-symlink file.'
    medium_archive=$(realpath -e -- "$medium_archive")
    original_hash=$(hash "$medium_archive")
    rehearsal_only=$(py sums "$medium_archive" "$root" "$rehearsal") || fail 'Medium provenance/SHA256SUMS verification failed.'
    printf 'Medium archive provenance: PASS\n'
    stamp=$(date -u +%Y%m%dt%H%M%S)_$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')
    target="scopesigma_restore_d081_$stamp"
    for directory in "$root/reports" "$root/reports/private" "$root/reports/private/backups"; do
      [[ -d "$directory" && ! -L "$directory" ]] || fail 'Backup path must be existing non-symlink directories (run isolated init).'
    done
    drill_dir="$root/reports/private/backups/d081-drill-$stamp"
    mkdir -- "$drill_dir"
    py step "$drill_dir/steps.jsonl" 'Preflight and medium checksum' "$SECONDS"
    begin_step 'Retrieve and verify archive'
    retrieved="$drill_dir/$(basename -- "$medium_archive")"
    exclusive_copy "$medium_archive" "$retrieved"
    [[ "$(hash "$retrieved")" == "$original_hash" && "$(hash "$medium_archive")" == "$original_hash" ]] || fail 'Retrieved archive checksum mismatch.'
    archive_checks "$retrieved" "$drill_dir"
    py sums-pair "$medium_archive" "$drill_dir" "$dump" "$drill_dir/medium-provenance.json" "$root" || fail 'Medium dump/metadata provenance verification failed.'
    dump_hash=$(hash "$drill_dir/$dump")
    end_step
    begin_step 'Start recovery PostgreSQL'
    compose up -d --no-deps --pull never --wait recovery-postgres > "$drill_dir/recovery-start.log" 2>&1 || fail 'Recovery PostgreSQL startup failed (see recovery-start.log).'
    recovery_id=$(compose ps -q recovery-postgres)
    [[ -n "$recovery_id" ]] || fail 'Recovery container missing.'
    verify_recovery_container "$recovery_id"
    end_step
    begin_step 'Restore and verify with db:restore'
    compose run --rm --no-deps --pull never recovery-operations pnpm db:restore -- \
      "/backups/$(basename -- "$drill_dir")/$dump" --database "$target" > "$drill_dir/restore-output.log" 2>&1 || fail 'db:restore failed (see private restore-output.log); target retained.'
    receipt=$(py receipt "$drill_dir/restore-output.log" "$target" "$dump_hash" "$(basename -- "$drill_dir")" "$dump" "$drill_dir" "$private_tmp/compose.json") || fail 'Restore receipt validation failed.'
    end_step
    begin_step 'Read-only restored counts'
    db_user=$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["services"]["recovery-postgres"]["environment"]["POSTGRES_USER"])' "$private_tmp/compose.json")
    py sql "$drill_dir/$dump.json" > "$private_tmp/counts.sql"
    sql=$(cat "$private_tmp/counts.sql")
    compose exec -T recovery-postgres psql -X -qAt -v ON_ERROR_STOP=1 -U "$db_user" -d "$target" -c "$sql" > "$drill_dir/counts-output.jsonl"
    py counts "$drill_dir/$dump.json" "$drill_dir/counts-output.jsonl" "$drill_dir/counts.json" || fail 'Restored row counts mismatch.'
    compose exec -T recovery-postgres psql -X -qAt -v ON_ERROR_STOP=1 -U "$db_user" -d "$target" \
      -c 'BEGIN READ ONLY; SELECT coalesce(json_agg(p ORDER BY code), '\''[]'\''::json) FROM (SELECT code,change_sequence FROM public.projects) p; COMMIT;' > "$drill_dir/projects.json"
    printf 'Projects (code / change_sequence):\n'; cat "$drill_dir/projects.json"
    end_step
    health=SKIPPED
    if ! "$skip_app"; then
      health=NOT_RUN
      begin_step 'Inspect restored application'
      image="$project-pilot:latest"
      docker_clean image inspect --format '{{.Id}}' "$image" > "$drill_dir/inspection-image.txt"
      inspection="$project-d081-inspect"
      if docker_clean container inspect "$inspection" >/dev/null 2>&1; then fail 'Inspection container name already exists; investigate manually.'; fi
      inspection_owned=true
      inspection_config="$run_config" compose --profile pilot run --no-deps --pull never --detach --name "$inspection" \
        --label "scopesigma.d081.drill=$stamp" --publish "127.0.0.1:$port:3000" \
        -e DATABASE_URL -e PURGE_DATABASE_URL= -e SCOPESIGMA_ADMIN_PASSWORD_HASH= \
        -e SCOPESIGMA_ALLOWED_HOSTS=localhost,127.0.0.1 pilot > "$drill_dir/inspection-start.log" 2>&1 || fail 'Inspection runtime startup failed.'
      inspect_owned || fail 'Inspection container ownership guard failed.'
      health=FAIL
      for ((attempt=0; attempt<60; attempt++)); do
        http=$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 2 "http://127.0.0.1:$port/api/health" || true)
        if [[ "$http" == 200 ]]; then health=PASS; break; fi
        sleep 1
      done
      [[ "$health" == PASS ]] || fail 'Inspection health did not return HTTP 200.'
      http=$(curl --silent --output "$drill_dir/app-projects.json" --write-out '%{http_code}' --max-time 15 "http://127.0.0.1:$port/api/projects")
      [[ "$http" == 200 ]] || fail 'Inspection project list did not return HTTP 200.'
      py projects "$drill_dir/app-projects.json" "$drill_dir/projects.json" || fail 'Inspection projects mismatch.'
      if ! "$keep_inspection"; then cleanup_inspection || fail 'Inspection cleanup failed.'; fi
      end_step
    fi
    [[ "$(hash "$medium_archive")" == "$original_hash" ]] || fail 'Medium archive changed during drill.'
    status=PASS
    ;;
  *) usage >&2; fail 'Unknown subcommand.' ;;
esac
