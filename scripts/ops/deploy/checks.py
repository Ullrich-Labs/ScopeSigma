"""Assertions for the recorded Dell deploy (#201). Each subcommand exits non-zero with a message on failure.

Run with python3 -I from the served checkout. HTTP goes through the host's curl with the site Host header
(SITE_HOST, SITE_APP_URL from the environment), so the runtime is reached exactly as the shell probes reach it.
"""
import hashlib
import ipaddress
import json
import os
import posixpath
import re
import stat
import subprocess
import sys
import tarfile
import tempfile
from datetime import datetime, timezone
from urllib.parse import parse_qs, urlsplit
from dataclasses import dataclass, field
from pathlib import Path

def fail(message):
    print(f'CHECK FAIL: {message}', file=sys.stderr)
    sys.exit(1)


def http_response(path, options=(), host=None, caddy=False):
    method = 'POST' if '--data' in options else 'GET'
    site = os.environ['SITE_HOST']
    port = os.environ.get('DEPLOY_PROXY_PORT', '443')
    authority = site if port == '443' else f'{site}:{port}'
    base = f'https://{authority}' if caddy else os.environ['SITE_APP_URL']
    connection = ['-k', '--resolve', f'{site}:{port}:127.0.0.1'] if caddy else []
    if port != '443':
        connection += ['--noproxy', '*']
    out = subprocess.run(['curl', '-sS', '--max-time', '30', *connection, '-H', 'Host: ' + (host or site),
                          '-D', '-', '-w', '\n%{http_code}', *options, base + path], capture_output=True, check=False)
    if out.returncode != 0:
        fail(f'{method} {path}: curl exit {out.returncode}')
    raw, _, code = out.stdout.rpartition(b'\n')
    raw_headers, _, body = raw.partition(b'\r\n\r\n')
    headers = {}
    for line in raw_headers.decode('iso-8859-1').splitlines()[1:]:
        key, _, value = line.partition(':')
        headers[key.lower()] = value.strip()
    return int(code), body, headers


def http(path, options=()):
    code, body, _ = http_response(path, options)
    return code, body


def http_get(path):
    return http(path)


def load(path):
    return json.loads(Path(path).read_text())


def about_before(e, previous, migrations, label):
    about = load(Path(e) / 'about-before.json')
    if (about.get('sourceRevision') != previous or about.get('releaseLabel') != label
            or about['migration']['appliedCount'] != int(migrations)):
        fail('About differs from the operator-side revision, release label or migration count')


def about_revision(file, revision):
    about = load(file)
    key = 'sourceRevision' if len(revision) == 40 else 'sourceRevisionShort'
    if about.get(key) != revision:
        fail(f"About shows {about.get(key)!r}, expected {revision}")


def about_after(e, rev, release_label, expected_migrations):
    before, after = load(Path(e) / 'about-before.json'), load(Path(e) / 'about-after.json')
    if after.get('sourceRevision') != rev or after.get('sourceDirty') != 'false':
        fail(f"About shows {after.get('sourceRevision')!r} dirty={after.get('sourceDirty')!r}, expected {rev} clean")
    label = release_label or before.get('releaseLabel')
    if after.get('releaseLabel') != label:
        fail(f"releaseLabel {after.get('releaseLabel')!r}, expected {label!r}")
    if after['migration']['appliedCount'] != int(expected_migrations):
        fail(f"migration appliedCount {after['migration']['appliedCount']}, expected {expected_migrations}")


def backup_verify(e):
    e = Path(e)
    raw = (e / 'backup.log').read_text()
    if '{' not in raw:
        fail('backup.log holds no result JSON')
    result = json.loads(raw[raw.index('{'):])
    if result.get('status') != 'COMPLETE':
        fail(f"backup status {result.get('status')!r}")
    root = Path('reports/private/backups')
    dump, metadata = root / Path(result['dumpPath']).name, root / Path(result['metadataPath']).name
    with dump.open('rb') as handle:
        if hashlib.file_digest(handle, 'sha256').hexdigest() != result['sha256']:
            fail('dump sha256 differs from the backup result')
    if json.loads(metadata.read_text())['backup']['sha256'] != result['sha256']:
        fail('metadata sha256 differs from the backup result')
    (e / 'backup-verified.json').write_text(json.dumps({
        'status': 'PASS', 'sha256': result['sha256'], 'dump': dump.name, 'tables': result.get('tables'),
        'baselines': result.get('baselines'), 'reports': result.get('reports')}, indent=2) + '\n')
    (e / 'backup-dump.txt').write_text(dump.name + '\n')


SIGN_IN = 'SCOPESIGMA_SIGN_IN'
ORIGIN = 'SCOPESIGMA_PUBLIC_ORIGIN'
ALLOWED_HOSTS = 'SCOPESIGMA_ALLOWED_HOSTS'
TENANT = 'SCOPESIGMA_ENTRA_TENANT_ID'
CLIENT = 'SCOPESIGMA_ENTRA_CLIENT_ID'
SECRET = 'SCOPESIGMA_ENTRA_CLIENT_SECRET'
GUESTS = 'SCOPESIGMA_ENTRA_ALLOW_GUESTS'
AUTHORITY = 'SCOPESIGMA_ENTRA_AUTHORITY'
LOCAL = 'unprotected-local'
ENTRA = 'entra'
SOURCE_KEYS = {'SOURCE_REVISION', 'SOURCE_COMMITTED_AT', 'SOURCE_DIRTY'}
ROTATION_KEYS = {SECRET, GUESTS, ALLOWED_HOSTS}
CUTOVER_KEYS = ROTATION_KEYS | {SIGN_IN, ORIGIN, TENANT, CLIENT, AUTHORITY} | SOURCE_KEYS
UUID = re.compile(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}', re.I | re.ASCII)
REVISION = re.compile(r'[a-f0-9]{40}')


def governed(key):
    return key.startswith(('SCOPESIGMA_ENTRA_', 'SOURCE_')) or key in {
        SIGN_IN, ORIGIN, ALLOWED_HOSTS, 'SCOPESIGMA_TRUSTED_PROXIES'}


def dotenv(file, order=None):
    """Read assignment records as data, preserving spelling for drift checks."""
    records = {}
    lines = iter(Path(file).read_bytes().decode('utf-8').split('\n'))
    for line in lines:
        if not line.strip() or line.lstrip().startswith('#'):
            continue
        match = re.fullmatch(r'[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_.-]*)[ \t]*(?:[=:](.*))?', line.removesuffix('\r'))
        if not match:
            fail('unsupported dotenv syntax')
        key, value = match.groups()
        if key in records:
            fail(f'ambiguous dotenv assignment for {key}')
        if governed(key):
            if (value is None or line != f'{key}={value}'
                    or re.search(r"""[\s'"$#\x00]""", value)):
                fail(f'ambiguous dotenv assignment for {key}')
        elif value is not None and value.lstrip().startswith(("'", '"')):
            # A subsequent physical line inside a quoted value is never an assignment.
            quoted = value.lstrip()
            end = re.compile(r'(?<!\\)' + re.escape(quoted[0]))
            quoted = quoted[1:]
            while not end.search(quoted):
                quoted = next(lines, None)
                if quoted is None:
                    fail(f'unterminated dotenv assignment for {key}')
                line += '\n' + quoted
        records.setdefault(key, []).append(line)
        if order is not None:
            order.append(key)
    return records


def env_values(records):
    return {key: lines[0].partition('=')[2] for key, lines in records.items() if governed(key)}


def valid_hostname(host):
    if host.startswith('[') and host.endswith(']'):
        try:
            ipaddress.IPv6Address(host[1:-1])
            return '%' not in host
        except ValueError:
            return False
    if re.fullmatch(r'[0-9.]+', host):
        try:
            ipaddress.IPv4Address(host)
            return True
        except ValueError:
            return False
    return len(host) <= 253 and all(re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?', part)
                                    for part in host.split('.'))


def parse_origin(value, key):
    match = re.fullmatch(r'(https?)://(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::([0-9]{1,5}))?/?', value, re.I | re.ASCII)
    if not match:
        fail(f'invalid {key}')
    scheme, host, raw_port = match.groups()
    scheme, host = scheme.lower(), host.lower()
    port = int(raw_port) if raw_port else None
    # WHATWG parses a host ending in a number as an IPv4 address, and normalizes
    # IPv6 spellings. The application's Host check rejects aliases.
    ends_in_number = re.fullmatch(r'(?:[0-9]+|0x[0-9a-f]*)', host.rsplit('.', 1)[-1])
    if (not valid_hostname(host) or (ends_in_number and not re.fullmatch(r'[0-9.]+', host)) or (port is not None and not 1 <= port <= 65535)
            or (host.startswith('[') and ipaddress.IPv6Address(host[1:-1]).compressed != host[1:-1])
            or (scheme == 'http' and host not in {'127.0.0.1', 'localhost', '[::1]'})):
        fail(f'invalid {key}')
    netloc = host if port in (None, 443 if scheme == 'https' else 80) else f'{host}:{port}'
    return f'{scheme}://{netloc}', host


def sign_in_settings(records):
    env = env_values(records)
    mode = env.get(SIGN_IN, LOCAL)
    if mode == LOCAL:
        if any(value for key, value in env.items() if key == ORIGIN or key.startswith('SCOPESIGMA_ENTRA_')):
            fail(f'mixed settings for {SIGN_IN}')
        return mode, '', ''
    if mode != ENTRA:
        fail(f'invalid {SIGN_IN}')
    for key in (TENANT, CLIENT):
        if not UUID.fullmatch(env.get(key, '')):
            fail(f'invalid {key}')
    if not env.get(SECRET):
        fail(f'invalid {SECRET}')
    origin, host = parse_origin(env.get(ORIGIN, ''), ORIGIN)
    allowed = env.get(ALLOWED_HOSTS, 'localhost,127.0.0.1,[::1]').lower().split(',')
    if any(not valid_hostname(item) for item in allowed):
        fail(f'invalid {ALLOWED_HOSTS}')
    if host not in allowed:
        fail(f'{ORIGIN} hostname is absent from {ALLOWED_HOSTS}')
    site_host = os.environ.get('SITE_HOST', '').lower()
    if site_host != host or site_host not in allowed:
        fail(f'SITE_HOST must match the {ORIGIN} hostname and be in {ALLOWED_HOSTS}')
    authority = 'https://login.microsoftonline.com'
    if override := env.get(AUTHORITY):
        if (os.environ.get('SITE_SIGN_IN_REHEARSAL') != 'true'
                or not re.fullmatch(r'http://(?:127\.0\.0\.1|localhost):[0-9]{1,5}', override)):
            fail(f'invalid {AUTHORITY}')
        authority, _ = parse_origin(override, AUTHORITY)
    if env.get(GUESTS, '') not in ('', 'true', 'false'):
        fail(f'invalid {GUESTS}')
    return mode, origin, authority


def sign_in_env(file):
    records = dotenv(file)
    mode, _, _ = sign_in_settings(records)
    print(f'mode={mode} keys={" ".join(sorted(env_values(records)))}')


def disposable_init_identity(file, root, project, scratch, port):
    identity = {'root': str(Path(root).resolve()), 'project': project,
                'scratch': str(Path(scratch).resolve()), 'port': port}
    atomic_private(file, (json.dumps(identity) + '\n').encode())


def disposable_paths(site_file, state_file, override, prefix, root, scratch, directory):
    root = Path(root).resolve()
    private = root / 'reports/private'
    if private.resolve() != private:
        fail('disposable site requires its own private evidence directory')
    defaults = Path.home() / '.config/scopesigma'
    if Path(site_file).resolve() == (defaults / 'deploy-site.env').resolve():
        fail('disposable site refuses the default site-file path')
    if Path(state_file).resolve() == (defaults / 'sign-in-state.json').resolve():
        fail('disposable site refuses the default sign-in state path')
    for file, label in ((site_file, 'site file'), (state_file, 'sign-in state path')):
        if not Path(file).resolve().is_relative_to(private):
            fail(f'disposable {label} must be under the checkout private evidence directory')
    file = private / 'disposable-site/identity.json'
    if file.resolve() != file:
        fail('invalid disposable project identity path')
    identity = json.loads(private_bytes(file))
    if (identity['root'] != str(root) or identity['project'] != prefix
            or not re.fullmatch(r'34[0-9]{2}', identity['port'])):
        fail('disposable site differs from its initialized project identity')
    if Path(scratch).resolve() != Path(identity['scratch']) or directory != 'backups':
        fail('disposable backup destination differs from its initialized scratch directory')
    if not Path(override).is_absolute() or not Path(override).is_file():
        fail('disposable site requires a Compose override')
    override = Path(override).resolve()
    if ':' in str(override) or not override.is_relative_to(private):
        fail('invalid disposable Compose override path')
    for image in re.findall(r"""(?:\bimage|'image'|"image")[ \t]*:[ \t]*['"]?([^\s,'"}]+)""", override.read_text()):
        if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9./_:@-]*', image):
            fail('disposable Compose override requires literal image references')
        if image.split(':', 1)[0] == prefix + '-main-migrate':
            fail('disposable Compose override uses the legacy colliding migrate repository')
        if (':dell' in image or 'main-migrate' in image) and not image.startswith(prefix + '-'):
            fail('disposable Compose override names an unprefixed runtime image')
    print(identity['port'])


def disposable_caddyfile(app_port, proxy_port, mode):
    route = f'reverse_proxy 127.0.0.1:{app_port}' if mode == 'normal' else 'respond "Maintenance" 503'
    return f'''{{
  admin unix//tmp/caddy-admin.sock
  auto_https disable_redirects
  default_sni 127.0.0.1
}}

https://127.0.0.1:{proxy_port} {{
  bind 127.0.0.1
  tls internal
  {route}
}}

https://:{proxy_port} {{
  bind 127.0.0.1
  respond "Unknown site." 421
}}
'''


def disposable_caddy(app_port, proxy_port, mode):
    print(disposable_caddyfile(app_port, proxy_port, mode), end='')


# Threat model: accidental production access and writes from containers.
# The rehearsal host operator account is trusted.
def disposable_compose(project, root, scratch, port, app_port=None, proxy_port=None):
    data = sys.stdin.buffer.read()
    config = json.loads(data)
    if config.get('name') != project:
        fail('rendered Compose project differs from the disposable project')
    checkout = Path(root).resolve()
    private = checkout / 'reports/private'
    site = private / 'disposable-site'
    backup_mount = {'/backups': (private / 'backups', False)}
    allowed_binds = {
        **dict.fromkeys(('pilot', 'operations', 'recovery-operations'), backup_mount),
        'mock-entra': {'/claims': (site / 'mock-input', True), '/settings': (site / 'mock-output', False)},
        'caddy': {f'/etc/caddy/{name}': (site / name, True) for name in ('Caddyfile', 'Caddyfile.maintenance')},
    }

    volumes = config.get('volumes', {})
    for kind, driver in (('volumes', 'local'), ('networks', 'bridge')):
        for key, definition in config.get(kind, {}).items():
            if (definition.get('external') or definition.get('name') != f'{project}_{key}'
                    or definition.get('driver', driver) != driver or definition.get('driver_opts')):
                fail(f'rendered disposable Compose {kind} must belong to the project')
    if any(config.get(kind) for kind in ('configs', 'secrets')):
        fail('rendered disposable Compose cannot load config or secret files')
    services = config['services']
    expected_images = {'pilot': f'{project}-pilot:dell', 'operations': f'{project}-operations:dell',
                       'migrate': f'{project}-migration:latest', 'mock-entra': f'{project}-app:latest'}
    database_services = {'pilot', 'purge', 'migrate', 'operations', 'postgres'}
    for name, service in services.items():
        if any(service.get(key) for key in
               ('privileged', 'devices', 'device_cgroup_rules', 'cap_add', 'pid', 'ipc',
                'uts', 'userns_mode', 'cgroup', 'cgroup_parent', 'security_opt')):
            fail(f'rendered disposable {name} privilege or namespace override is unsupported')
        if build := service.get('build'):
            context = Path(build.get('context', '')).resolve()
            dockerfile = (context / build.get('dockerfile', 'Dockerfile')).resolve()
            if not context.is_relative_to(checkout) or not dockerfile.is_relative_to(checkout):
                fail(f'rendered disposable {name} build context and Dockerfile must be inside the checkout')
            if any(build.get(key) for key in ('additional_contexts', 'dockerfile_inline', 'ssh', 'secrets',
                                              'privileged', 'entitlements', 'network')):
                fail(f'rendered disposable {name} build uses unsupported inputs or privileges')
            if build.get('args', {}) not in ({}, {'QUALITY_DEPENDENCIES': 'quality-dependencies'}):
                fail(f'rendered disposable {name} build uses unsupported arguments')
        image = service.get('image', '')
        if name in expected_images and image != expected_images[name]:
            fail(f'rendered disposable {name} image must belong to the project')
        if (':dell' in image or 'main-migrate' in image) and not image.startswith(project + '-'):
            fail('rendered disposable image must belong to the project')
        if any(service.get(key) for key in ('env_file', 'label_file')):
            fail('rendered disposable Compose snapshot cannot load additional files')
        if name in database_services:
            environment = service.get('environment', {})
            resolver_settings = ('extra_hosts', 'dns', 'dns_search', 'dns_opt', 'links', 'external_links',
                                 'hostname', 'domainname')
            connection_settings = {'PGHOST', 'PGHOSTADDR', 'PGPORT', 'PGSERVICE', 'PGSERVICEFILE', 'PGSYSCONFDIR'}
            if any(service.get(key) for key in resolver_settings) or connection_settings.intersection(environment):
                fail(f'rendered disposable {name} cannot override database hostname resolution')
        if service.get('volumes_from'):
            fail('rendered disposable Compose volumes_from is unsupported')
        mode = service.get('network_mode')
        networks = service.get('networks', {})
        if mode:
            if mode != 'host' or name not in ('pilot', 'mock-entra', 'caddy') or networks:
                fail('rendered disposable Compose network mode is outside the project')
        elif networks != {'default': None} and networks != {'default': {}}:
            fail('rendered disposable services must use only the project default network without overrides')
        if any(binding.get('host_ip') != '127.0.0.1'
               or not re.fullmatch(r'34[0-9]{2}', str(binding.get('published'))) for binding in service.get('ports', [])):
            fail(f'rendered disposable {name} ports must be published on isolated loopback')
        if name == 'pilot' and mode != 'host':
            fail('rendered disposable pilot requires host networking for its loopback PostgreSQL connection')
        if name == 'pilot' and app_port is not None:
            environment = service['environment']
            if (environment.get('HOSTNAME') != '127.0.0.1' or str(environment.get('PORT')) != app_port
                    or service.get('entrypoint') or service.get('command') or service.get('ports')):
                fail('rendered disposable pilot must listen on the initialized loopback port')
        binds = allowed_binds.get(name, {})
        for mount in service.get('volumes', []):
            kind, source = mount['type'], mount.get('source', '')
            if kind == 'bind':
                wanted = binds.get(mount['target'])
                if wanted != (Path(source).resolve(), mount.get('read_only', False)):
                    message = 'mock Entra mounts must expose only claims read-only and the separate settings directory' if name == 'mock-entra' else 'bind source is outside the allowed disposable paths'
                    fail(f'rendered disposable {message}')
                if not Path(source).is_absolute() or Path(source) != Path(source).resolve():
                    fail('rendered disposable bind source must be canonical')
            if kind == 'volume' and (source not in volumes or name == 'mock-entra'):
                fail('rendered disposable Compose volume is outside the project')
            if kind not in ('bind', 'volume', 'tmpfs'):
                fail('rendered disposable Compose mount type is unsupported')
        if name == 'mock-entra':
            if {mount['target'] for mount in service.get('volumes', [])} != binds.keys():
                fail('rendered mock Entra mounts must expose only claims read-only and the separate settings directory')
            if proxy_port is not None:
                command = service.get('command', [])
                if (len(command) != 8 or command[:5] != ['node', '--import', 'tsx', 'tests/support/mock-entra/rehearsal.ts',
                                                          f'https://127.0.0.1:{proxy_port}']
                        or not re.fullmatch(r'34[0-9]{2}', command[5]) or command[5] in (port, app_port, proxy_port)
                        or command[6:] != ['/claims', '/settings'] or service.get('entrypoint') or service.get('ports')):
                    fail('rendered disposable mock must use its loopback driver')

        if name == 'caddy' and proxy_port is not None:
            if service.get('command') or service.get('entrypoint') or service.get('ports'):
                fail('rendered disposable Caddy must use its generated loopback configuration')
            expected_files = {'Caddyfile': 'normal', 'Caddyfile.maintenance': 'maintenance'}
            if {mount['target'] for mount in service.get('volumes', []) if mount['type'] == 'bind'} != binds.keys():
                fail('rendered disposable Caddy is missing its loopback configurations')
            for filename, variant in expected_files.items():
                if (site / filename).read_text() != disposable_caddyfile(app_port, proxy_port, variant):
                    fail('rendered disposable Caddy must use its generated loopback configuration')

    postgres = services['postgres']
    ports = postgres.get('ports', [])
    expected = ('127.0.0.1', '5432', port, 'tcp')
    if len(ports) != 1 or tuple(str(ports[0].get(key)) for key in ('host_ip', 'target', 'published', 'protocol')) != expected:
        fail('rendered disposable PostgreSQL must publish the initialized loopback port')

    def check_database(environment, key, host, db_port):
        try:
            url = urlsplit(environment.get(key, ''))
            matches = (url.scheme in ('postgres', 'postgresql') and url.hostname == host
                       and url.port == db_port and not url.query and not url.fragment)
        except ValueError:
            matches = False
        if not matches:
            fail(f'rendered {key} must target disposable PostgreSQL')

    for key in ('DATABASE_URL', 'PURGE_DATABASE_URL'):
        check_database(services['pilot']['environment'], key, '127.0.0.1', int(port))
    # The backup and migration services use the project network.
    for service in ('operations', 'migrate', 'purge'):
        if service == 'purge' and service not in services:
            continue
        environment = services[service]['environment']
        for key in ('DATABASE_URL', 'DATABASE_ADMIN_URL', 'APPLICATION_DATABASE_URL', 'PURGE_DATABASE_URL'):
            if key == 'DATABASE_URL' or key in environment:
                check_database(environment, key, 'postgres', 5432)

    print(hashlib.sha256(data).hexdigest())


def disposable_exec(file, digest, root, project, *args):
    # Read once, hash those bytes, then give Compose the same bytes on stdin.
    # Compose receives no snapshot pathname that it could reopen.
    if not file or not digest:
        fail('validated Compose snapshot is unavailable')
    data = private_bytes(file)
    if hashlib.sha256(data).hexdigest() != digest:
        fail('validated Compose snapshot changed')
    environment = os.environ.copy()
    for key in ('COMPOSE_FILE', 'COMPOSE_PATH_SEPARATOR', 'COMPOSE_PROFILES'):
        environment.pop(key, None)
    command = ['docker', 'compose', '--project-directory', root, '--project-name', project,
               '--env-file', '/dev/null', '-f', '-', '--profile', '*', *args]
    with os.fdopen(os.memfd_create('disposable-compose', os.MFD_CLOEXEC), 'w+b') as snapshot:
        snapshot.write(data)
        snapshot.seek(0)
        os.dup2(snapshot.fileno(), 0)
        os.execvpe(command[0], command, environment)


def env_value(file, key):
    if key == 'COMPOSE_PROJECT_NAME':
        lines = dotenv(file).get(key, [])
        if len(lines) != 1 or not re.fullmatch(r'COMPOSE_PROJECT_NAME=[a-z0-9_-]+', lines[0]):
            fail('missing or ambiguous COMPOSE_PROJECT_NAME')
        print(lines[0].partition('=')[2])
        return
    if key not in SOURCE_KEYS | {'SCOPESIGMA_TRUSTED_PROXIES'}:
        fail('dotenv key is unavailable to scripts')
    print(env_values(dotenv(file)).get(key, ''))


def env_diff(before, after, allowed_set, require_sign_in='false', *, report=True):
    a_order, b_order = [], []
    a, b = dotenv(before, a_order), dotenv(after, b_order)
    changed = {key for key in a.keys() | b.keys() if a.get(key) != b.get(key)}
    allowed = {'source': SOURCE_KEYS, 'cutover': CUTOVER_KEYS, 'rotation': ROTATION_KEYS, 'rotation-deployed': ROTATION_KEYS | SOURCE_KEYS}[allowed_set]
    if extra := changed - allowed:
        fail('unapproved .env changes: ' + ' '.join(sorted(extra)))
    if require_sign_in == 'true':
        # Compose interpolation may depend on assignment order. Preserve the order
        # of unrelated keys and keep explicitly changed values out of their inputs.
        a_order = [key for key in a_order if key not in allowed]
        b_order = [key for key in b_order if key not in allowed]
        reordered = {first for first, second in zip(a_order, b_order, strict=True) if first != second}
        references = re.compile(r'\$(?:\{)?(?:' + '|'.join(sorted(allowed | SOURCE_KEYS)) + r')\b')
        dependent = {key for key in set(b_order) if any(references.search(line) for line in b[key])}
        if unrelated := reordered | dependent:
            fail('unapproved .env changes: ' + ' '.join(sorted(unrelated)))
        if not changed - SOURCE_KEYS:
            fail('--env-target needs a sign-in setting change')
    if report:
        print(' '.join(sorted(changed)))


def private_bytes(file):
    with os.fdopen(os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as handle:
        info = os.fstat(handle.fileno())
        if not stat.S_ISREG(info.st_mode) or stat.S_IMODE(info.st_mode) != 0o600 or info.st_uid != os.geteuid():
            fail('private input must be an operator-owned regular file with mode 600')
        return handle.read()


def atomic_private(file, contents, *, replace_symlink=False):
    path = Path(file)
    if (path.is_symlink() and not replace_symlink) or (not path.is_symlink() and path.exists() and not path.is_file()):
        fail(f'refusing non-regular destination: {path.name}')
    fd, temp = tempfile.mkstemp(dir=path.parent, prefix=f'.{path.name}.')
    try:
        with os.fdopen(fd, 'wb') as handle:
            handle.write(contents)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp, path)
        directory = os.open(path.parent, os.O_DIRECTORY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        Path(temp).unlink(missing_ok=True)


def snapshot(source, destination, require_private='false'):
    data = private_bytes(source) if require_private == 'true' else Path(source).read_bytes()
    atomic_private(destination, data)


def env_update(source, rev, committed_at, destination):
    values = {'SOURCE_REVISION': rev, 'SOURCE_COMMITTED_AT': committed_at, 'SOURCE_DIRTY': 'false'}
    records = dotenv(source)
    text = Path(source).read_bytes().decode('utf-8')
    for key, value in values.items():
        if key not in records:
            fail(f'.env must hold exactly one {key} line')
        pattern = r'^' + key + r'=.*$'
        if len(re.findall(pattern, text, re.M)) != 1:
            fail(f'ambiguous dotenv assignment for {key}')
        text = re.sub(pattern, lambda _: f'{key}={value}', text, flags=re.M)
    atomic_private(destination, text.encode())


def release_label(file):
    matches = re.findall(r'^export const RELEASE_LABEL = "([^"\r\n]+)";$', Path(file).read_text(), re.M)
    if len(matches) != 1:
        fail('could not read RELEASE_LABEL from the recorded revision')
    print(matches[0])


RUNTIME_FIELDS = ('revision', 'pilot', 'operations', 'mainMigrate')


def valid_runtime(runtime):
    return (REVISION.fullmatch(runtime.get('revision', ''))
            and all(re.fullmatch(r'sha256:[A-Za-z0-9-]+', runtime.get(key, '')) for key in RUNTIME_FIELDS[1:])
            and Path(runtime.get('evidence', '')).is_absolute())


STATE_RUNTIMES = ('lastEnforcing', 'previousEnforcing', 'stoppedRuntime', 'cutoverTarget')


def state_read(file):
    if not os.path.lexists(file):
        return {'state': 'unprotected'}
    data = json.loads(private_bytes(file))
    state = data.get('state')
    if (state not in {'cutover-started', 'enforcing', 'shut-down'}
            or not isinstance(data.get('since'), str)
            or (state == 'enforcing' and not data.get('lastEnforcing'))
            or (state == 'shut-down' and not data.get('stoppedRuntime'))
            or (state == 'cutover-started' and data.get('lastEnforcing'))
            or any(data.get(key) is not None and not valid_runtime(data[key]) for key in STATE_RUNTIMES)):
        fail('invalid private sign-in state')
    return data


def runtime_ids(runtime):
    return tuple(runtime[key] for key in RUNTIME_FIELDS) if runtime else ('-',) * len(RUNTIME_FIELDS)


def state_show(file):
    data = state_read(file)
    print(data['state'], *runtime_ids(data.get('lastEnforcing')), *runtime_ids(data.get('stoppedRuntime')))


def state_runtime(file, field):
    runtime = state_read(file).get(field)
    if field not in STATE_RUNTIMES or not runtime:
        fail('requested runtime is absent from the private sign-in state')
    print(*runtime_ids(runtime))


def write_state(file, evidence, data):
    path = Path(file)
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    contents = (json.dumps(data, indent=2) + '\n').encode()
    atomic_private(path, contents)
    atomic_private(Path(evidence) / 'sign-in-state.json', contents)


def state_write(file, evidence, state, *runtime):
    data = state_read(file)
    old_state = data['state']
    if (state not in {'cutover-started', 'enforcing', 'shut-down'}
            or (state == 'cutover-started' and old_state != 'unprotected')
            or (state == 'enforcing' and old_state == 'unprotected')):
        fail('invalid sign-in state transition')
    runtime = dict(zip(RUNTIME_FIELDS, runtime, strict=True), evidence=evidence)
    if not valid_runtime(runtime):
        fail('invalid runtime for sign-in state transition')
    last = data.get('lastEnforcing')
    previous = data.get('previousEnforcing')
    next_state = {'state': state, 'since': data.get('since', datetime.now(timezone.utc).isoformat()),
                  'lastEnforcing': last, 'previousEnforcing': previous}
    if state == 'enforcing':
        # A forward recovery replaces a stopped runtime whose latest probe failed.
        next_state.update(lastEnforcing=runtime, previousEnforcing=last if old_state == 'enforcing' else None)
    elif state == 'cutover-started':
        next_state['cutoverTarget'] = runtime
    else:
        runtime['envSha256'] = hashlib.sha256(Path('.env').read_bytes()).hexdigest()
        next_state['stoppedRuntime'] = runtime
    write_state(file, evidence, next_state)


def state_matches_env(state_file, field, env_file):
    runtime = state_read(state_file).get(field)
    if field == 'stoppedRuntime':
        recorded = (runtime or {}).get('envSha256')
        if not recorded:
            fail('verified shutdown configuration was not recorded')
        if hashlib.sha256(private_bytes(env_file)).hexdigest() != recorded:
            fail('environment differs from the verified shutdown configuration')
        return
    if field not in ('lastEnforcing', 'previousEnforcing') or not runtime:
        fail('verified enforcing configuration is absent')
    if private_bytes(Path(runtime['evidence']) / 'env-after') != private_bytes(env_file):
        fail('environment differs from the verified enforcing configuration')


def state_distinct_evidence(state_file, evidence):
    data = state_read(state_file)
    destination = Path(evidence).resolve()
    result = destination / 'result.txt'
    completed = result.is_symlink() or (result.is_file() and result.read_bytes().startswith(b'DEPLOY PASS '))
    if completed or any(data.get(key) and Path(data[key]['evidence']).resolve() == destination for key in STATE_RUNTIMES):
        fail('use a new evidence directory to preserve the recorded enforcing and shutdown snapshots')


def state_restore(state_file, evidence, field, operations):
    data = state_read(state_file)
    if data['state'] != 'enforcing' or field not in ('lastEnforcing', 'previousEnforcing') or not data.get(field):
        fail('invalid enforcing rollback record')
    restored = dict(data[field], operations=operations)
    if not valid_runtime(restored):
        fail('invalid restored runtime')
    data['lastEnforcing'] = restored
    if field == 'previousEnforcing':
        data['previousEnforcing'] = None
    write_state(state_file, evidence, data)


# This line is deliberately invalid dotenv syntax. Compose must reject it
# before a new container can inherit the default unprotected-local settings.
QUARANTINE_MARKER = b'! deployment environment quarantined: recover approved Entra settings first\n'


def env_quarantined():
    if Path('.env').read_bytes() != QUARANTINE_MARKER:
        sys.exit(1)


def env_quarantine(evidence):
    path = Path('.env')
    try:
        contents = path.read_bytes()
    except FileNotFoundError:
        contents = None
    if contents == QUARANTINE_MARKER:
        return
    if contents is not None:
        # Deploy and rollback hold the ship lock, including across retries.
        snapshot = Path(evidence) / 'env-quarantined'
        number = 1
        while snapshot.exists() or snapshot.is_symlink():
            number += 1
            snapshot = Path(evidence) / f'env-quarantined.{number}'
        atomic_private(snapshot, contents)
    atomic_private(path, QUARANTINE_MARKER, replace_symlink=True)


def cutover_restore(state_file):
    data = state_read(state_file)
    runtime = data.get('cutoverTarget')
    if data['state'] != 'cutover-started' or not runtime:
        fail('approved cutover runtime is absent from the private sign-in state')
    cutover_evidence = Path(runtime['evidence'])
    before, after = cutover_evidence / 'env-before', cutover_evidence / 'env-after'
    approved = cutover_evidence / 'env-target'
    before_bytes, after_bytes = private_bytes(before), private_bytes(after)
    private_bytes(approved)
    if (sign_in_settings(dotenv(after))[0] != ENTRA
            or env_values(dotenv(after)).get('SOURCE_REVISION') != runtime['revision']
            or Path('.env').read_bytes() not in (before_bytes, after_bytes, QUARANTINE_MARKER)):
        fail('interrupted cutover environment could not be verified')
    env_diff(before, approved, 'cutover', 'true', report=False)
    env_diff(approved, after, 'source', report=False)
    atomic_private('.env', after_bytes)
    print(*runtime_ids(runtime)[1:])


def sign_in_record(evidence, transition, state_file, mode):
    data = state_read(state_file)
    e = Path(evidence)
    changed = e / 'env-values-keys.txt'
    snapshots = {key: str(e / key) for key in ('env-before', 'env-target', 'env-after') if (e / key).is_file()}
    record = {'signIn': {'transition': transition, 'state': data['state'], 'mode': mode,
                         'lastEnforcingRevision': (data.get('lastEnforcing') or {}).get('revision'),
                         'secretPresent': mode == ENTRA, 'changedKeys': changed.read_text().split() if changed.exists() else [],
                         'snapshots': snapshots}}
    atomic_private(e / 'sign-in.json', (json.dumps(record, indent=2) + '\n').encode())

def env_changed_keys(before, after):
    """Keys whose value differs; the key sets must be identical. Prints the sorted changed keys, space separated."""
    a, b = dotenv(before), dotenv(after)
    if set(a) != set(b):
        fail(f'.env key set changed: {sorted(set(a) ^ set(b))}')
    if [k for k in a if not k.startswith('SOURCE_')] != [k for k in b if not k.startswith('SOURCE_')]:
        fail('unrelated .env assignments were reordered')
    print(' '.join(sorted(k for k in a if a[k] != b[k])))


def projects_unchanged(e):
    before = load(Path(e) / 'projects-before.json')
    after = load(Path(e) / 'projects-after.json')
    if not isinstance(before, list) or not isinstance(after, list) or len(before) != len(after):
        fail('project listing changed')

    added_fields = set()
    for old_project, new_project in zip(before, after):
        if not isinstance(old_project, dict) or not isinstance(new_project, dict):
            fail('project listing changed')
        existing_fields = {key: new_project[key] for key in old_project.keys() & new_project.keys()}
        # Compare JSON so that a boolean and a number remain distinct, including inside nested values.
        if json.dumps(old_project, sort_keys=True) != json.dumps(existing_fields, sort_keys=True):
            fail('project listing changed')
        added_fields.update(new_project.keys() - old_project.keys())
    if added_fields:
        print(f'Added project fields: {json.dumps(sorted(added_fields))}')


def calculators(e):
    out = []
    for project in load(Path(e) / 'projects-before.json'):
        code, body = http_get('/api/projects/' + project['id'] + '/calculators')
        models = json.loads(body).get('models') if code == 200 else None
        if code != 200 or not isinstance(models, list) or not models:
            fail(f"calculators for {project.get('code')}: status {code}")
        out.append({'code': project.get('code'), 'status': code, 'models': len(models)})
    (Path(e) / 'calculators-probe.json').write_text(json.dumps({'projects': len(out), 'result': 'PASS', 'perProject': out}, indent=2) + '\n')


ACTOR_OPTIONS = ('-H', 'Content-Type: application/json',
                 '-H', 'X-ScopeSigma-Actor-Key: 1b377cb6-3e49-44e5-a084-a5363288bc53',
                 '-H', 'X-ScopeSigma-Actor-Name: Deploy%20probe', '--data', '{}')


def smoke(e):
    paths, assets = ['/', '/admin', '/api/health'], set()
    for path in paths:
        code, body = http_get(path)
        if code != 200:
            fail(f'GET {path}: {code}')
        assets.update(re.findall(r'(?:src|href)="(/_next/static/[^" ]+)"', body.decode('utf-8', 'replace')))
    for path in sorted(assets):
        code, _ = http_get(path)
        if code != 200:
            fail(f'GET {path}: {code}')
    auth_status, _ = http_get('/api/auth/sign-in')
    if auth_status != 404:
        fail(f'GET /api/auth/sign-in: expected unprotected-local 404, got {auth_status}')
    projects = load(Path(e) / 'projects-before.json')
    # Preflight uses the normal write headers but never creates a user or mutates a project.
    project_id = projects[0]['id'] if projects else '00000000-0000-4000-8000-000000000000'
    preflight_status, _ = http(f'/api/projects/{project_id}/baselines/preflight', ACTOR_OPTIONS)
    if preflight_status != (200 if projects else 404):
        fail(f'Local actor baseline preflight returned {preflight_status}')
    (Path(e) / 'smoke.json').write_text(json.dumps({
        'pages': len(paths), 'assets': len(assets), 'signIn': auth_status,
        'localActorPreflight': preflight_status, 'result': 'PASS',
    }, indent=2) + '\n')


def json_body(body):
    try:
        value = json.loads(body)
    except (ValueError, UnicodeError):
        return {}
    return value if isinstance(value, dict) else {}


def health_available(body):
    data = json_body(body)
    database = data.get('database')
    return data.get('status') == 'ok' and isinstance(database, dict) and database.get('status') == 'available'


def health(file):
    if not health_available(Path(file).read_bytes()):
        fail('/api/health did not report an available database')
    print('200 database available')


def require_error(path, status, expected, **options):
    code, body, _ = http_response(path, **options)
    error = json_body(body).get('error')
    if code != status or not isinstance(error, dict) or error.get('code') != expected:
        fail(f'{path}: expected {status} {expected}, got {code}')


def entra_smoke(evidence, projects_file):
    mode, origin, authority = sign_in_settings(dotenv('.env'))
    if mode != ENTRA:
        fail('Entra smoke requires an Entra configuration')
    host = urlsplit(origin).netloc
    code, body, _ = http_response('/api/health', host=host)
    if code != 200 or not health_available(body):
        fail('/api/health did not report an available database on the public host')
    for path in ('/', '/admin'):
        code, _, headers = http_response(path, host=host)
        location = urlsplit(headers.get('location', ''))
        if (code != 302 or f'{location.scheme}://{location.netloc}{location.path}' != f'{origin}/sign-in'
                or parse_qs(location.query).get('returnTo') != [path]):
            fail(f'{path}: expected a sign-in redirect, got {code}')
    code, body, _ = http_response('/sign-in', host=host)
    if code != 200:
        fail(f'/sign-in: expected 200, got {code}')
    assets = set(re.findall(r'(?:src|href)="(/_next/static/[^" ]+)"', body.decode('utf-8', 'replace')))
    if not assets:
        fail('/sign-in: no static assets found')
    for path in sorted(assets):
        code, _, _ = http_response(path, host=host)
        if code != 200:
            fail(f'sign-in static asset: expected 200, got {code}')
    code, _, headers = http_response('/api/auth/sign-in', host=host)
    if code not in (302, 303) or not headers.get('location', '').startswith(authority + '/'):
        fail(f'/api/auth/sign-in: expected a provider redirect, got {code}')

    projects = Path(projects_file).read_text().splitlines()
    project_id = projects[0].split('|', 1)[0] if projects else '00000000-0000-4000-8000-000000000000'
    paths = ['/api/about', '/api/projects', f'/api/projects/{project_id}/calculators', '/api/diagnostics/events']
    for path in paths:
        require_error(path, 401, 'SIGN_IN_REQUIRED', host=host)
    require_error(f'/api/projects/{project_id}/baselines/preflight', 401, 'SIGN_IN_REQUIRED', host=host, options=ACTOR_OPTIONS)
    # A loopback rehearsal can itself use 127.0.0.1; use a different authority there.
    require_error('/api/projects', 403, 'HOST_REJECTED', host='localhost' if host == '127.0.0.1' else '127.0.0.1')
    Path(evidence).write_text(json.dumps({'result': 'PASS', 'signedOut': 401, 'foreignHost': 403,
                                         'assets': len(assets), 'signedIn': 'manual'}) + '\n')


def caddy_signed_out():
    _, origin, _ = sign_in_settings(dotenv('.env'))
    host = urlsplit(origin).netloc
    for path in ('/api/projects', '/api/about'):
        require_error(path, 401, 'SIGN_IN_REQUIRED', host=host, caddy=True)
        print(f'Caddy {path}: 401 SIGN_IN_REQUIRED')


def caddy_unavailable(path, codes):
    code, body, headers = http_response(path, caddy=True)
    try:
        json.loads(body)
    except (ValueError, UnicodeError):
        pass
    else:
        fail('Caddy returned JSON after access shutdown' if codes is None else f'{path}: Caddy returned JSON')
    server = headers.get('server', '').lower()
    unavailable = (500 <= code < 600 and 'caddy' in server) if codes is None else (code in codes and server == 'caddy')
    if not unavailable or 'via' in headers or 'json' in headers.get('content-type', '').lower():
        fail('Caddy did not report the app unavailable' if codes is None else f'{path}: expected Caddy 503 without Via or JSON')
    return code


def caddy_down():
    print(f"Caddy {caddy_unavailable('/api/health', None)}, no app JSON")


def caddy_maintenance():
    for path in ('/', '/api/projects', '/api/health', '/api/backups/download'):
        caddy_unavailable(path, (503,))
        print(f'Caddy {path}: maintenance 503, no app JSON')


def trusted_proxy_log(cid):
    # Inspect logs without persisting raw runtime output in the deployment record.
    run = subprocess.run(['docker', 'logs', cid], capture_output=True, check=False)
    if run.returncode:
        sys.exit(2)
    sys.exit(0 if b'Invalid SCOPESIGMA_TRUSTED_PROXIES' in run.stdout + run.stderr else 1)


def migrations(file, expected_count=None):
    lines = Path(file).read_text().splitlines()
    count = lines[1] if len(lines) == 2 else ''
    if (not count.isascii() or not count.isdigit() or not lines[0].startswith(f'{count}|')
            or (expected_count is not None and count != expected_count)):
        fail(f'{file}: invalid migration count or latest migration ID')
    print(count)


def migration_plan(before, applied_count, expected_count, destination):
    directory = Path('drizzle')
    entries = load(directory / 'meta/_journal.json')['entries']
    lines = Path(before).read_text().splitlines()
    if len(lines) != int(applied_count) or len(entries) != int(expected_count):
        fail('migration ledger or target journal differs from the expected count')
    last_timestamp = int(lines[-1].split('|')[1]) if lines else -1
    for index, entry in enumerate(entries[len(lines):], start=len(lines)):
        timestamp, tag = entry['when'], entry['tag']
        if (entry['idx'] != index or type(timestamp) is not int or timestamp <= last_timestamp
                or not re.fullmatch(r'[a-zA-Z0-9_-]+', tag)):
            fail('target migration journal would not append in the recorded order')
        sql = (directory / f'{tag}.sql').read_bytes()
        lines.append(f'{hashlib.sha256(sql).hexdigest()}|{timestamp}')
        last_timestamp = timestamp
    atomic_private(destination, ('\n'.join(lines) + '\n').encode())


def outside_next(path):
    return not path.startswith('app/.next/')


def f14_approvals(lines):
    approved, removed = {}, set()
    for number, line in enumerate(lines, 1):
        line = line.strip()
        if not line or line.startswith('#'):
            continue
        match line.split():
            case ['removed:', path] if outside_next(path):
                kind, pin = 'removed', None
            case [path, '->', linkname]:
                kind, pin = 'symlink', linkname
            case [path, digest] if re.fullmatch(r'[0-9a-f]{64}', digest):
                kind, pin = 'sha256', digest
            case [path]:
                kind, pin = 'bare', None
            case _:
                raise ValueError(f'F-14 approval list: malformed line {number}')
        if (not path.startswith('app/') or '\0' in line
                or any(part in ('', '.', '..') for part in path.split('/'))):
            raise ValueError(f'F-14 approval list: malformed line {number}')
        if path in approved or path in removed:
            raise ValueError(f'F-14 approval list: duplicate path on line {number}')
        if kind == 'removed':
            removed.add(path)
        else:
            approved[path] = (kind, pin)
    return approved, removed


@dataclass
class F14Image:
    files: set[str] = field(default_factory=set)
    regular_files: set[str] = field(default_factory=set)
    directories: set[str] = field(default_factory=set)
    symlinks: dict[str, str] = field(default_factory=dict)
    hardlinks: dict[str, str] = field(default_factory=dict)
    captured: dict[str, bytes] = field(default_factory=dict)


def f14_inventory(stream, capture):
    tree = F14Image()
    with tarfile.open(fileobj=stream, mode='r|') as archive:
        for member in archive:
            path = posixpath.normpath('/' + member.name.lstrip('/')).lstrip('/')
            if not path.startswith('app/'):
                continue
            if member.isdir():
                tree.directories.add(path)
                continue
            tree.files.add(path)
            if member.issym():
                tree.symlinks[path] = member.linkname
            elif member.islnk():
                tree.hardlinks[path] = member.linkname
            elif member.isfile():
                tree.regular_files.add(path)
                if path in capture:
                    tree.captured[path] = archive.extractfile(member).read()
    return tree


def f14_export(image, capture):
    cid = subprocess.check_output(['docker', 'create', '--network', 'none', image]).decode().strip()
    try:
        proc = subprocess.Popen(['docker', 'export', cid], stdout=subprocess.PIPE)
        tree = f14_inventory(proc.stdout, capture)
        if proc.wait() != 0:
            fail(f'docker export {image} failed')
        return tree
    finally:
        subprocess.check_call(['docker', 'rm', cid], stdout=subprocess.DEVNULL)


def f14_symlink_evidence(symlinks):
    # Interpret relative link text from its containing directory within the image.
    # This normalizes the path without dereferencing other links or using the host filesystem.
    return {
        path: {'linkname': linkname, 'resolvedTarget': posixpath.normpath('/' + posixpath.join(
            posixpath.dirname(path), linkname).lstrip('/'))}
        for path, linkname in sorted(symlinks.items())
    }


def f14_compare(live, candidate, approved, removed, deleted, tracked, git_bytes, limit):
    a, b = live.files, candidate.files
    only_live = sorted(filter(outside_next, a - b))
    only_cand = sorted(filter(outside_next, b - a))
    new_symlinks = candidate.symlinks.keys() - live.symlinks.keys()
    replaced_symlinks = (live.symlinks.keys() & b) - candidate.symlinks.keys()
    changed_symlinks = {path for path in live.symlinks.keys() & candidate.symlinks.keys()
                        if outside_next(path) and live.symlinks[path] != candidate.symlinks[path]}
    unexpected = [f'missing in candidate (not deleted in range): {x}'
                  for x in only_live if x not in deleted and x not in removed]
    unexpected += [f'new file outside .next without an approval: {x}'
                   for x in sorted(filter(outside_next, (b - a) | new_symlinks)) if x not in approved]
    unexpected += [f'symlink replaced without approval: {x}'
                   for x in sorted(filter(outside_next, replaced_symlinks)) if x not in approved]
    unexpected += [f'changed symlink target requires a matching pin: {x}' for x in sorted(changed_symlinks)
                   if x not in approved]

    removal_results = {}
    for path in sorted(removed):
        present_in_live = path in live.regular_files or path in live.hardlinks or path in live.symlinks
        present_in_candidate = path in b or path in candidate.directories
        removal_results[path] = {'ok': present_in_live and not present_in_candidate}
        if not present_in_live:
            unexpected.append(f'approved removal absent from live: {path}')
        if present_in_candidate:
            unexpected.append(f'approved removal still present in candidate: {path}')

    results = {}
    for path, (kind, pin) in sorted(approved.items()):
        git_path = path.removeprefix('app/')
        if path in candidate.symlinks:
            linkname = candidate.symlinks[path]
            problem = None
            if git_path in tracked:
                problem = 'tracked path requires a regular file'
            elif kind == 'sha256':
                problem = 'sha256 pin requires a regular file'
            elif kind == 'bare' and (path in live.regular_files or path in live.hardlinks):
                problem = 'bare approval requires a regular file'
            elif kind == 'bare' and path in changed_symlinks:
                problem = 'changed symlink target requires a matching pin'
            elif kind == 'symlink' and pin != linkname:
                problem = 'approved symlink target differs from its pin'
            results[path] = {'linkname': linkname, 'new': path in new_symlinks, 'ok': problem is None}
            if problem:
                unexpected.append(f'{problem}: {path}')
        elif kind == 'symlink':
            unexpected.append(f'symlink pin requires a symlink: {path}')
        elif path in candidate.captured:
            data = candidate.captured[path]
            digest = hashlib.sha256(data).hexdigest()
            ok = pin is None or pin == digest
            if git_path in tracked:
                ok = ok and data == git_bytes.get(git_path)
            results[path] = {'sha256': digest, 'new': path in only_cand, 'ok': ok}
            if not ok:
                unexpected.append(f'approved file differs from its expectation: {path}')
        else:
            unexpected.append(f'approved file missing in candidate: {path}')
    red_flags = f14_red_flags(candidate)
    delta = len(b) - len(a)
    if limit is not None and abs(delta) > limit:
        unexpected.append(f'file-count delta {delta} exceeds the limit {limit}')
    return {'liveFiles': len(a), 'candidateFiles': len(b), 'countDelta': delta, 'countLimit': limit,
            'onlyLiveOutsideNext': only_live, 'onlyCandidateOutsideNext': only_cand,
            'symlinks': {'live': f14_symlink_evidence(live.symlinks), 'candidate': f14_symlink_evidence(candidate.symlinks)},
            'changedSymlinksOutsideNext': sorted(changed_symlinks),
            'hardlinks': {'live': [{'path': path, 'linkname': name} for path, name in sorted(live.hardlinks.items())],
                          'candidate': [{'path': path, 'linkname': name} for path, name in sorted(candidate.hardlinks.items())]},
            'approved': results, 'approvedRemovals': removal_results,
            'warnings': unexpected, 'redFlags': red_flags, 'result': 'FAIL' if red_flags else 'PASS'}


def f14_red_flags(candidate):
    paths = candidate.files | candidate.directories
    # Tar hardlink targets are archive-relative. Symlink targets are resolved
    # relative to the link's parent in the image, never on the host.
    targets = {entry['resolvedTarget'].lstrip('/') for entry in f14_symlink_evidence(candidate.symlinks).values()}
    targets.update(posixpath.normpath('/' + name.lstrip('/')).lstrip('/') for name in candidate.hardlinks.values())
    private_roots = ('app/config/public-snapshot', 'app/reports/private', 'app/.git', 'app/input/legacy', 'app/input/phases')
    env_name = re.compile(r'(^|/)\.env(?:\.[^/]*)?(/|$)', re.IGNORECASE)
    credential_name = re.compile(r'(?:\.pgpass|\.npmrc|\.netrc|\.git-credentials|credentials\.json|id_(?:rsa|ed25519|ecdsa|dsa).*|.*\.(?:pem|key|p12|pfx))', re.DOTALL | re.IGNORECASE)
    credential_path = re.compile(r'(^|/)(\.aws/credentials|\.docker/config\.json)$', re.IGNORECASE)
    private = sorted(path for path in paths | targets
                     if any(path.lower() == root or path.lower().startswith(root + '/') for root in private_roots)
                     or env_name.search(path) or credential_path.search(path) or credential_name.fullmatch(posixpath.basename(path)))
    sharp = re.compile(r'(^|/)(sharp|@img[+/][^/]*|sharp@[^/]*|[^/]*libvips[^/]*)(/|$)')
    return ([f'private path present: {path}' for path in private]
            + [f'missing regular file: {path}' for path in ('app/LICENSE', 'app/LICENSING.md')
               if path not in candidate.regular_files]
            + [f'sharp/libvips present: {path}' for path in sorted(paths | targets) if sharp.search(path)])


def f14_git_names(args):
    return set(os.fsdecode(subprocess.check_output(args)).split('\0')) - {''}


def f14(e, live, cand, prev, rev, limit, approved_file):
    """Record the runtime /app differences and reject forbidden candidate contents."""
    warnings = []
    approved, removed = {}, set()
    if approved_file:
        try:
            approved, removed = f14_approvals(Path(approved_file).read_text().splitlines())
        except (OSError, UnicodeError):
            warnings.append('F-14 approval list could not be read')
        except ValueError as error:
            warnings.append(str(error))
    try:
        limit = int(limit)
        if limit < 0:
            raise ValueError()
    except ValueError:
        limit = None
        warnings.append('F-14 file-count threshold is invalid')
    live_tree = f14_export(live, ())
    candidate_tree = f14_export(cand, approved)
    deleted = {'app/' + x for x in f14_git_names(
        ['git', 'diff', '-z', '--no-renames', '--name-only', '--diff-filter=D', prev, rev])}
    tracked = f14_git_names(['git', 'ls-tree', '-r', '-z', '--name-only', rev])
    git_bytes = {}
    for path in sorted(candidate_tree.captured):
        git_path = path.removeprefix('app/')
        if git_path in tracked and approved[path][0] != 'symlink':
            entry = subprocess.check_output(
                ['git', 'ls-tree', '-z', rev, '--', ':(literal)' + git_path])
            # Git stores a symlink's link text as blob bytes too. Only regular modes can match.
            if entry.partition(b' ')[0] in (b'100644', b'100755'):
                git_bytes[git_path] = subprocess.check_output(['git', 'show', f'{rev}:{git_path}'])

    res = f14_compare(live_tree, candidate_tree, approved, removed, deleted, tracked, git_bytes, limit)
    res['warnings'][:0] = warnings
    (Path(e) / 'f14-check.json').write_text(json.dumps(res, indent=2) + '\n')
    print(json.dumps(res, indent=1))
    for warning in res['warnings']:
        print('F-14 advisory: ' + json.dumps(warning)[1:-1], file=sys.stderr)
    if res['redFlags']:
        fail('F-14: ' + '; '.join(res['redFlags']))


COMMANDS = {'about-before': about_before, 'about-revision': about_revision, 'about-after': about_after, 'backup-verify': backup_verify,
            'disposable-paths': disposable_paths, 'disposable-init-identity': disposable_init_identity,
            'disposable-caddy': disposable_caddy, 'disposable-compose': disposable_compose, 'disposable-exec': disposable_exec, 'sign-in-env': sign_in_env, 'env-value': env_value, 'env-diff': env_diff, 'snapshot': snapshot,
            'state-show': state_show, 'state-runtime': state_runtime, 'state-matches-env': state_matches_env,
            'state-distinct-evidence': state_distinct_evidence, 'state-restore': state_restore,
            'state-write': state_write, 'cutover-restore': cutover_restore,
            'env-quarantined': env_quarantined, 'env-quarantine': env_quarantine, 'sign-in-record': sign_in_record,
            'release-label': release_label, 'health': health, 'entra-smoke': entra_smoke,
            'caddy-signed-out': caddy_signed_out, 'caddy-down': caddy_down, 'caddy-maintenance': caddy_maintenance, 'trusted-proxy-log': trusted_proxy_log,
            'env-update': env_update, 'env-changed-keys': env_changed_keys, 'projects-unchanged': projects_unchanged,
            'calculators': calculators, 'smoke': smoke, 'migrations': migrations, 'migration-plan': migration_plan, 'f14': f14}

if __name__ == '__main__':
    if len(sys.argv) < 2 or sys.argv[1] not in COMMANDS:
        fail('usage: checks.py <' + '|'.join(COMMANDS) + '> args...')
    try:
        COMMANDS[sys.argv[1]](*sys.argv[2:])
    except (OSError, ValueError, TypeError, AttributeError, KeyError):
        # Do not include exception details from private files or HTTP responses.
        fail(f'{sys.argv[1]} could not read or validate its input')
