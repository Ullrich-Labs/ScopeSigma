#!/usr/bin/env python3
"""Stub host tools for src/verification/deploy-scripts.test.ts (#201): docker, curl, gh, mountpoint, findmnt.

State lives in the JSON file named by FAKE_STATE; every docker call is appended to FAKE_DOCKER_LOG. Nothing here
touches a real Docker engine or network.
"""
import hashlib
import io
import json
import os
import re
import signal
import sys
import tarfile
from pathlib import Path
from urllib.parse import urlencode, urlsplit

FIXTURE = Path(__file__).resolve().parent
STATE = Path(os.environ.get('FAKE_STATE', FIXTURE / 'state.json'))
tool = Path(sys.argv[0]).name
args = sys.argv[1:]
if tool in ('docker', 'curl') and (trace := os.environ.get('FAKE_COMBINED_LOG')):
    with open(trace, 'a') as log:
        log.write(tool + '\n')
IMAGE_PREFIX = os.environ['FAKE_IMAGE_PREFIX']


def load():
    return json.loads(STATE.read_text())


def save(state):
    STATE.write_text(json.dumps(state))


def resolve(state, ref):
    if ref.startswith('sha256:'):
        return ref if any(v == ref for v in state['tags'].values()) or ref in state.get('ids', []) else None
    return state['tags'].get(ref)


def fmt(template, state, ref, image_id):
    tags = [t for t, v in state['tags'].items() if v == image_id]
    return (template.replace('{{.Id}}', image_id).replace('{{.Size}}', '100')
            .replace('{{len .RepoTags}}', str(len(tags))))


def pilot_revision(state):
    pilot = state['containers']['pilot-cid']
    return pilot.get('env', {}).get('SOURCE_REVISION', state['revisionOf'].get(pilot['image'], 'unknown'))


def pilot_running(state):
    return (not state.get('pilotRemoved') and state['containers']['pilot-cid'].get('running', True)
            and 'pilot' not in state.get('missingContainers', []))


def docker():
    state = load()
    with open(os.environ.get('FAKE_DOCKER_LOG', FIXTURE / 'docker.log'), 'a') as log:
        log.write(' '.join(args) + '\n')
    a = list(args)
    if a[0] == 'build':
        ref = a[a.index('-t') + 1]
        state['tags'][ref] = 'sha256:build-' + a[a.index('--target') + 1]
        save(state)
        return
    if a[0] == 'rmi':
        ref = a[-1]
        if ref in state['tags']:
            del state['tags'][ref]
            if image := state.get('startUsingImageDuringRemoval'):
                state['containers']['late-container'] = {'image': image}
        elif ref in state.get('ids', []):
            state['ids'].remove(ref)
        else:
            sys.exit(1)
        save(state)
        return
    if a == ['system', 'df'] and state.get('retentionDiskUsageFails'):
        sys.exit(1)
    if a == ['builder', 'prune', '-f']:
        return
    if a == ['system', 'df'] or a[:2] in (['network', 'ls'], ['volume', 'ls']):
        return
    if a[:2] == ['image', 'inspect']:
        rest = a[2:]
        template = None
        if rest and rest[0] in ('-f', '--format'):
            template, rest = rest[1], rest[2:]
        for ref in rest:
            image_id = resolve(state, ref)
            if image_id is None or (not pilot_running(state) and ref == state.get('failStoppedImageInspection')):
                print(f'Error: No such image: {ref}', file=sys.stderr)
                sys.exit(1)
            print(fmt(template, state, ref, image_id) if template else json.dumps([{'Id': image_id}]))
        return
    if a[:2] == ['image', 'tag']:
        image_id = resolve(state, a[2])
        if image_id is None:
            sys.exit(1)
        state['tags'][a[3]] = image_id
        save(state)
        return
    if a[0] == 'ps':
        if a[1:] == ['-aq']:
            print('\n'.join(state['containers']))
        elif '--filter' in a:
            if any('working_dir' in option for option in a):
                print(json.dumps([state.get('composeOwnerToken', ''), state.get('composeWorkingDir', '')]))
        elif a[1:] == ['--format', '{{.Image}}']:
            print('\n'.join(state.get('runningRefs', [])))
        return
    if a[:2] == ['context', 'inspect']:
        print('unix:///fixture.sock')
        return
    if a[:2] == ['container', 'inspect']:
        for cid in a[4:]:
            print(state['containers'][cid]['image'])
        return
    if a[0] == 'images':
        if '--filter' in a:
            project = state.get('postgresProject', IMAGE_PREFIX + '-main')
            if f'label=com.docker.compose.project={project}' in a:
                print('\n'.join(state.get('untaggedMigrate', [])))
        else:
            print('\n'.join(state['tags']))
        return
    if a[0] == 'inspect':
        template, cid = a[2], a[3]
        container = state['containers'][cid]
        out = {'{{.Image}}': container['image'], '{{.State.Running}}': str(container.get('running', True)).lower(),
               '{{.State.StartedAt}}': '2026-01-01T00:00:00Z'}.get(template)
        if out is None and 'config-hash' in template:
            out = state.get('postgresConfigHash', 'h1')
        if out is None and 'com.docker.compose.project' in template:
            out = state.get('postgresProject', IMAGE_PREFIX)
        print(out)
        return
    if a[0] == 'logs':
        sys.stdout.write(state.get('logs', ''))
        return
    if a[0] == 'create':
        print('c-' + resolve(state, a[-1]))
        return
    if a[0] == 'export':
        buffer = io.BytesIO()
        with tarfile.open(fileobj=buffer, mode='w') as archive:
            for name in state['rootfs'][a[1][2:]]:
                data = name.encode()
                info = tarfile.TarInfo(name)
                info.size = len(data)
                archive.addfile(info, io.BytesIO(data))
        sys.stdout.buffer.write(buffer.getvalue())
        return
    if a[0] == 'rm':
        if a[-1] == 'pilot-cid':
            if pilot_running(state) and '-f' not in a[1:-1]:
                sys.exit(1)
            state['pilotRemoved'] = True
            save(state)
        return
    if a[0] == 'start' and a[-1] == 'pilot-cid':
        if state.get('pilotRemoved'):
            sys.exit(1)
        state['containers']['pilot-cid']['running'] = True
        save(state)
        return
    if a[0] == 'compose':
        env_file = Path(a[a.index('--env-file') + 1] if '--env-file' in a else '.env')
        if env_file.is_file() and env_file.read_bytes().startswith(b'! deployment environment quarantined:'):
            print('invalid dotenv assignment', file=sys.stderr)
            sys.exit(1)
        c = a[1:]
        while c and c[0] in ('--profile', '--env-file', '--project-name', '--project-directory', '-f'):
            c = c[2:]
        is_snapshot = '-f' in a and a[a.index('-f') + 1] == '-'
        if is_snapshot:
            if c[0] == 'down' and state.get('replaceSnapshotDuringDown'):
                original = Path(os.environ['DEPLOY_COMPOSE_SNAPSHOT'])
                replacement = original.with_suffix('.replacement')
                replacement.write_text('{"name":"wrong-project"}')
                os.replace(replacement, original)
            snapshot = json.load(sys.stdin)
        if c[:3] == ['ps', '-a', '-q'] and c[3] == 'pilot':
            if not state.get('pilotRemoved') and 'pilot' not in state.get('missingContainers', []):
                print('pilot-cid')
        elif c[:2] == ['ps', '-q']:
            present = pilot_running(state) if c[2] == 'pilot' else c[2] not in state.get('missingContainers', [])
            if present:
                print({'pilot': 'pilot-cid', 'postgres': 'postgres-cid'}[c[2]])
        elif c == ['config', '--format', 'json']:
            project = a[a.index('--project-name') + 1] if '--project-name' in a else state.get(
                'postgresProject', 'scopesigma-dev-disposable-fixture')
            host = os.environ.get('PGHOST', '127.0.0.1')
            db = f'postgresql://synthetic@{host}:3402/synthetic'
            database = {key: os.environ.get(source, db) for key, source in (
                ('DATABASE_URL', 'PILOT_DATABASE_URL'), ('PURGE_DATABASE_URL', 'PURGE_DATABASE_URL'))}
            database.update(HOSTNAME='127.0.0.1', PORT='3499')
            document = {'name': project, 'services': {
                'pilot': {'image': f'{project}-pilot:dell', 'network_mode': 'host', 'environment': database},
                'operations': {'image': f'{project}-operations:dell', 'networks': {'default': None},
                               'environment': {'DATABASE_URL': 'postgresql://synthetic@postgres:5432/synthetic'}},
                'migrate': {'image': f'{project}-migration:latest', 'networks': {'default': None},
                            'environment': {'DATABASE_URL': 'postgresql://synthetic@postgres:5432/synthetic'}},
                'postgres': {'networks': {'default': None},
                             'ports': [{'host_ip': '127.0.0.1', 'target': 5432, 'published': '3402', 'protocol': 'tcp'}]},
            }}
            overrides = state.get('renderedCompose', {}).copy()
            for name, override in (overrides.pop('services', {}) | state.get('serviceOverrides', {})).items():
                document['services'].setdefault(name, {}).update(override)
            document.update(overrides)
            if any(option.endswith('/selected.yaml') for option in a):
                document['services']['pilot']['environment']['MOCK_SELECTED_OVERRIDE'] = 'selected'
            print(json.dumps(document))
        elif c[0] == 'down':
            if is_snapshot:
                pilot_env = snapshot['services']['pilot']['environment']
                state['downUsedSelectedSnapshot'] = pilot_env.get('MOCK_SELECTED_OVERRIDE') == 'selected'
                save(state)
            return
        elif c[:2] == ['config', '--hash']:
            print('postgres h1')
        elif c[:2] == ['config', '--images']:
            print('postgres:18')
        elif c[0] == 'exec' and 'printenv' in c:
            if not pilot_running(state):
                sys.exit(1)
            values = {'SCOPESIGMA_TRUSTED_PROXIES': '172.20.0.1', 'SOURCE_DIRTY': 'false',
                      'SCOPESIGMA_SIGN_IN': state.get('signInMode', 'unprotected-local'), 'SOURCE_REVISION': pilot_revision(state)}
            values.update(state['containers']['pilot-cid'].get('env', {}))
            if values.get(c[-1]) is None:
                sys.exit(1)
            print(values[c[-1]])
        elif c[0] == 'exec':
            sql = c[-1] if is_snapshot else sys.stdin.read()
            if 'change_sequence' in sql:
                print('P1|6' if state.get('counterChanged') and state.get('upCount') == 1 else 'P1|5')
            elif 'to_regclass' in sql:
                print('t\nf' if state.get('dbLatch') else 'f\nf')
            elif 'select id, code, status, hidden' in sql:
                print('p1|P1|ACTIVE|f')
            else:
                assert '__drizzle_migrations' in sql, sql
                n = state['migrations']
                def entry(number):
                    if number == 24 and Path('drizzle/0023_x.sql').is_file():
                        digest = hashlib.sha256(Path('drizzle/0023_x.sql').read_bytes()).hexdigest()
                        if state.get('migrationHashMismatch'):
                            digest = '0' * 64
                        return f'{digest}|1700000023000'
                    if number == 2 and state.get('earlierMigrationHashMismatch'):
                        return 'different-hash|1700000000000'
                    return f'hash{number}|1700000000000'

                if 'select hash, created_at' in sql:
                    for number in range(1, n + 1):
                        print(entry(number))
                else:
                    print(f'{n}|{entry(n)}\n{n}')
        elif c[0] == 'run' and c[-1] == 'migrate':
            if state.get('failMigrate'):
                print('migration failed', file=sys.stderr)
                sys.exit(1)
            state['migrations'] += state.get('pendingMigrations', 0)
            save(state)
            if state.get('killAfterMigrate'):
                os.kill(os.getppid(), signal.SIGKILL)
            if state.get('failAfterMigrate'):
                print('role provisioning failed after migration', file=sys.stderr)
                sys.exit(1)
        elif c[0] == 'run' and 'scripts/ops/db-backup.ts' in c:
            root = Path('reports/private/backups')
            root.mkdir(parents=True, exist_ok=True)
            dump = root / 'scopesigma-test.dump'
            dump.write_bytes(b'dump')
            digest = hashlib.sha256(b'dump').hexdigest()
            if state.get('corruptBackup'):
                dump.write_bytes(b'corrupt dump')
            (root / 'scopesigma-test.dump.json').write_text(json.dumps({
                'status': 'COMPLETE', 'backup': {'filename': dump.name, 'bytes': dump.stat().st_size, 'sha256': digest}}))
            print('backup log line')
            print(json.dumps({'status': 'COMPLETE', 'dumpPath': str(dump), 'metadataPath': str(dump) + '.json',
                              'sha256': digest, 'tables': 1, 'baselines': 0, 'reports': 0}))
        elif c[0] == 'up':
            if state.get('upHangs') or state.pop('upHangsOnce', False):
                # A pilot that never gets healthy must still return before the deadline.
                save(state)
                if '--wait-timeout' not in c:
                    print('fake docker: unbounded compose up --wait would hang', file=sys.stderr)
                    sys.exit(98)
                print('container pilot is unhealthy: timeout waiting', file=sys.stderr)
                sys.exit(1)
            pilot = state['containers']['pilot-cid']
            state['pilotRemoved'] = False
            pilot['image'] = state['tags'][f'{IMAGE_PREFIX}-pilot:dell']
            pilot['running'] = True
            pilot['env'] = {}
            for line in Path('.env').read_text().splitlines():
                key, _, value = line.partition('=')
                if key in ('SCOPESIGMA_SIGN_IN', 'SCOPESIGMA_PUBLIC_ORIGIN', 'SCOPESIGMA_ENTRA_AUTHORITY',
                           'SCOPESIGMA_TRUSTED_PROXIES', 'SOURCE_REVISION', 'SOURCE_DIRTY'):
                    pilot['env'][key] = value
            state['signInMode'] = pilot['env'].get('SCOPESIGMA_SIGN_IN', 'unprotected-local')
            state['upCount'] = state.get('upCount', 0) + 1
            save(state)
        elif c[0] == 'stop' and c[-1] == 'pilot':
            if state.get('stopFails'):
                sys.exit(1)
            state['containers']['pilot-cid']['running'] = False
            save(state)
        else:
            print('fake docker: unsupported compose call ' + ' '.join(c), file=sys.stderr)
            sys.exit(99)
        return
    print('fake docker: unsupported call ' + ' '.join(a), file=sys.stderr)
    sys.exit(99)


def curl():
    state = load()
    if trace := os.environ.get('FAKE_CURL_ARGV_LOG'):
        with open(trace, 'a') as log:
            log.write(json.dumps(args) + '\n')
    headers, write_out, output, dump_headers, fail_flag, url, max_time = {}, None, None, None, False, None, None
    a = list(args)
    data = None
    i = 0
    while i < len(a):
        x = a[i]
        if x == '-H':
            k, _, v = a[i + 1].partition(':')
            headers[k.strip().lower()] = v.strip()
            i += 2
        elif x == '--data':
            data = a[i + 1]; i += 2
        elif x == '-w':
            write_out = a[i + 1]; i += 2
        elif x == '-o':
            output = a[i + 1]; i += 2
        elif x == '-D':
            dump_headers = a[i + 1]; i += 2
        elif x in ('--resolve', '--max-time', '--noproxy'):
            max_time = max_time or (a[i + 1] if x == '--max-time' else None)
            i += 2
        elif x.startswith('-'):
            fail_flag = fail_flag or 'f' in x
            i += 1
        else:
            url = x; i += 1
    m = re.match(r'(https?)://([^/]+)(/.*)?$', url)
    scheme, path = m.group(1), m.group(3) or '/'
    if scheme == 'https' and urlsplit(url).port != state.get('proxyPort'):
        print('unexpected proxy port', file=sys.stderr)
        sys.exit(7)
    host = headers.get('host', '')
    site = os.environ['FAKE_SITE_HOST']
    with open(os.environ['FAKE_CURL_LOG'], 'a') as log:
        log.write(f'{scheme} {host} {path} {"POST" if data is not None else "GET"}\n')
    def transport_error(code, status='000'):
        if write_out:
            print(write_out.replace('%{http_code}', str(status)), end='')
        sys.exit(code)

    if scheme == 'http' and not pilot_running(state) and not state.get('portStillOpen'):
        transport_error(7)
    if state.get('curlHangs') or (state.get('upCount') == 1 and state.get('hangsOnNewPath') == path):
        if max_time is None:
            print('fake curl: unbounded request would hang', file=sys.stderr)
            sys.exit(98)
        print(f'curl: (28) Operation timed out after {max_time} seconds', file=sys.stderr)
        transport_error(28)
    resp_headers, status, body = ['content-type: application/json'], 200, b''
    is_entra = state.get('signInMode') == 'entra'
    pilot_env = state['containers']['pilot-cid'].get('env', {})
    port_suffix = f":{state['proxyPort']}" if 'proxyPort' in state else ''
    origin = pilot_env.get('SCOPESIGMA_PUBLIC_ORIGIN', f'https://{site}{port_suffix}').rstrip('/')
    authority = pilot_env.get('SCOPESIGMA_ENTRA_AUTHORITY', 'https://login.microsoftonline.com')
    public_host = urlsplit(origin).netloc
    maintenance = state.get('maintenance')
    if scheme == 'https' and maintenance is not None:
        code, resp_headers, text = maintenance.get(path, [503, ['server: Caddy'], 'Maintenance'])
        status, body = code, text.encode()
    elif scheme == 'https' and host != 'evil.example' and not pilot_running(state):
        resp_headers, status, body = ['server: Caddy'], 502, b''
    elif scheme == 'https' and host == 'evil.example':
        resp_headers, body = ['server: Caddy'], b''
    elif host != site and state.get('probeFail'):
        status, body = 200, b'{"status":"ok"}'
    elif (host not in {site, public_host}
          or (is_entra and host != public_host and path != '/api/health')
          or (not is_entra and host not in state.get('localAllowedHosts', [site]))):
        status, body = 403, b'{"error":{"code":"HOST_REJECTED"}}'
    elif is_entra and path in ('/', '/admin'):
        resp_headers, status = ['location: ' + origin + '/sign-in?' + urlencode({'returnTo': path})], 302
    elif is_entra and path == '/api/auth/sign-in':
        resp_headers, status = ['location: ' + authority + '/tenant/oauth2/v2.0/authorize'], 302
    elif is_entra and path.startswith('/api/') and path != '/api/health':
        status, body = 401, b'{"error":{"code":"SIGN_IN_REQUIRED"}}'
        if ((state.get('entraProbeFail') and state.get('upCount') == 1 and path == '/api/diagnostics/events')
                or (state.get('rollbackProbeFail') and state.get('upCount') == 2 and path == '/api/diagnostics/events')
                or (scheme == 'https' and (state.get('caddyEntraProbeFail')
                    or state.get('caddyFailUpCount') == state.get('upCount', 0)))):
            status, body = 200, b'{}'
    elif path == '/api/about':
        if state.get('aboutUnavailable'):
            transport_error(7)
        if state.get('aboutTimeoutStatus'):
            transport_error(28, state['aboutTimeoutStatus'])
        status = state.get('aboutStatus', status)
        rev = state.get('aboutRevision') or pilot_revision(state)
        body = json.dumps({'sourceRevision': rev, 'sourceRevisionShort': rev[:7], 'sourceDirty': 'false',
                           'releaseLabel': 'v0.2.0', 'migration': {'appliedCount': state['migrations'], 'latestId': state['migrations']}}).encode()
    elif path == '/api/projects':
        body = (b'[{"id":"p1","code":"P2"}]' if state.get('projectChanged') and state.get('upCount') == 1
                else b'[{"id":"p1","code":"P1"}]')
    elif path == '/api/auth/sign-in':
        status, body = 404, b''
    elif path == '/api/projects/p1/baselines/preflight':
        valid_actor = bool(headers.get('x-scopesigma-actor-key') and headers.get('x-scopesigma-actor-name'))
        status, body = (200 if data == '{}' and valid_actor else 400), b'{}'
    elif path == '/api/projects/p1/calculators':
        body = b'{"models":[{"id":"m"}]}'
    elif path == '/api/health':
        if state.get('forwardHealthStatus') and state.get('upCount') == 1:
            status = state['forwardHealthStatus']
        body = b'{"status":"ok","database":{"status":"available"}}'
    elif path in ('/', '/admin', '/sign-in'):
        resp_headers, body = ['content-type: text/html'], b'<html><script src="/_next/static/app.js"></script></html>'
    elif path == '/_next/static/app.js':
        resp_headers, body = ['content-type: text/javascript'], b'ok'
    else:
        status, body = 404, b'{}'
    if fail_flag and status >= 400:
        print(f'curl: (22) The requested URL returned error: {status}', file=sys.stderr)
        transport_error(22, status)
    out = sys.stdout.buffer
    if dump_headers == '-':
        out.write((f'HTTP/2 {status}\r\n' + ''.join(h + '\r\n' for h in resp_headers) + '\r\n').encode())
    if output is None:
        out.write(body)
    elif output != '/dev/null':
        Path(output).write_bytes(body)
    if write_out:
        out.write(write_out.replace('\\n', '\n').replace('%{http_code}', str(status))
                  .replace('%{size_download}', str(len(body))).encode())


if tool == 'docker':
    docker()
elif tool == 'curl':
    curl()
elif tool == 'mountpoint':
    state = load()
    sys.exit(32 if state.get('scratchUnmounted') else int(bool(state.get('usbUnavailable'))))
elif tool == 'gh':
    state = load()
    if args[:2] == ['api', '--paginate']:
        if state.get('gateStatusLookupFails'):
            print('fake gh: status lookup failed', file=sys.stderr)
            sys.exit(1)
        print(json.dumps(state.get('gateStatuses', [])))
    elif len(args) == 2 and args[0] == 'api' and args[1].startswith('repos/{owner}/{repo}/commits/'):
        pass
    elif len(args) >= 4 and args[:3] == ['api', '--method', 'POST'] and args[3].startswith('repos/{owner}/{repo}/statuses/'):
        status = dict(value.split('=', 1) for value in args[5::2])
        state['gateStatuses'] = [dict(status, id=1, created_at='2026-12-01T00:00:00Z')]
        save(state)
    elif args[:6] == ['issue', 'list', '--label', 'gate-red', '--state', 'open']:
        if issue := state.get('openGateRedIssue'):
            print(issue)
    elif args[:2] in (['issue', 'create'], ['issue', 'comment']):
        state.setdefault('gateIssueActions', []).append(args[:3])
        state['openGateRedIssue'] = 123
        save(state)
        print('https://example.invalid/issues/123')
    else:
        print('fake gh: unexpected gate query', file=sys.stderr)
        sys.exit(99)
elif tool == 'findmnt':
    if '--target' in args:
        print(load().get('scratchMountTarget', '/'))
    else:
        print('exfat' if 'FSTYPE' in args else os.environ['FAKE_USB_SOURCE'])
else:
    sys.exit(99)
