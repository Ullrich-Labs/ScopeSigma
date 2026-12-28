#!/usr/bin/env python3
"""Stateful Docker boundary for the cutover CLI (synthetic values only)."""
import json
import pathlib
import re
import sys

root = pathlib.Path(__file__).resolve().parent.parent
state_file = root / 'docker-state.json'
s = json.loads(state_file.read_text())
a = sys.argv[1:]
with (root / 'calls.jsonl').open('a') as log:
    log.write(json.dumps(a) + '\n')


def save():
    state_file.write_text(json.dumps(s))


def filters(args, labels):
    for i, arg in enumerate(args):
        if arg == '--filter':
            key, _, value = args[i + 1].removeprefix('label=').partition('=')
            if labels.get(key) != value:
                return False
    return True


RELEASE_HEADER = '# Standalone installed instance.'


def envfile(path):
    """KEY=value lines; one pair of matching surrounding quotes is removed."""
    result = {}
    for line in path.read_text().split('\n'):
        if '=' in line and not line.lstrip().startswith('#'):
            key, value = line.split('=', 1)
            if len(value) > 1 and value[0] in '\'"' and value[-1] == value[0]:
                value = value[1:-1]
            result[key] = value
    return result


def interpolate(text, env):
    """Compose interpolation subset used by the release file: $$, ${V}, ${V-d}, ${V:-d}, ${V?m}, ${V:?m}."""
    def one(m):
        if m.group(0) == '$$':
            return '$'
        name, op, arg = m.group(1), m.group(2) or '', m.group(3) or ''
        value = env.get(name)
        empty = value is None or (op.startswith(':') and value == '')
        if op.endswith('-'):
            return arg if empty else value
        if op.endswith('?'):
            if empty:
                raise SystemExit('required variable ' + name + ' is missing a value')
            return value
        return value or ''
    return re.sub(r'\$\$|\$\{([A-Z_][A-Z0-9_]*)(?:(:?[-?])([^}]*))?\}', one, text)


def scalar(value):
    value = value.strip()
    if len(value) > 1 and value[0] in '\'"' and value[-1] == value[0]:
        return value[1:-1]
    return value


def release_config(text, env, project):
    """Resolve the release Compose file's services, environment and volumes (block mappings only)."""
    services, section, service, key, top_volumes = {}, None, None, None, []
    for raw in text.split('\n'):
        if not raw.strip() or raw.lstrip().startswith('#'):
            continue
        indent = len(raw) - len(raw.lstrip(' '))
        line = raw.strip()
        if indent == 0:
            section = line.rstrip(':')
        elif section == 'volumes' and indent == 2:
            top_volumes.append(line.rstrip(':'))
        elif section == 'services' and indent == 2:
            service = line.rstrip(':')
            services[service] = {}
        elif section == 'services' and indent == 4:
            key, _, value = line.partition(':')
            if value.strip():
                services[service][key] = scalar(interpolate(value, env))
            else:
                services[service][key] = {} if key == 'environment' else []
        elif section == 'services' and indent == 6 and key == 'environment':
            name, _, value = line.partition(':')
            services[service]['environment'][name] = scalar(interpolate(value, env))
        elif section == 'services' and indent == 6 and key == 'volumes' and line.startswith('- '):
            source, _, target = interpolate(line[2:], env).partition(':')
            if not source.startswith(('/', '.')):
                services[service]['volumes'].append({'type': 'volume', 'source': source, 'target': target.split(':')[0]})
    # Compose drops services outside the active profiles (the cutover passes --profile pilot only).
    services.pop('operations', None)
    return {'services': services, 'volumes': {k: {'name': project + '_' + k} for k in top_volumes}, 'networks': {'default': {'name': project + '_default'}}}


def container(cid, project, service, run=None):
    labels = {'com.docker.compose.project': project, 'com.docker.compose.service': service}
    if run:
        labels['io.scopesigma.cutover.run'] = run
    s['containers'][cid] = {'labels': labels, 'running': True}


if a[0] in ('info','load'):
    pass
elif a[0] == 'ps':
    for cid, c in s['containers'].items():
        if filters(a, c['labels']) and (c['running'] or '-aq' in a):
            print(cid)
elif a[:2] == ['volume', 'ls'] or a[:2] == ['network', 'ls']:
    for name, labels in s[a[0] + 's'].items():
        if filters(a, labels):
            print(name)
elif a[:2] == ['volume', 'inspect']:
    name = a[-1]
    if name not in s['volumes']:
        sys.exit(1)
    if '--format' in a:
        key = a[a.index('--format')+1].split('\"')[1]
        print(s['volumes'][name].get(key, '<no value>'))
elif a[:2] == ['volume', 'create']:
    labels = dict(a[i + 1].split('=', 1) for i, arg in enumerate(a) if arg == '--label')
    s['volumes'][a[-1]] = labels
    print(a[-1])
elif a[0] == 'inspect':
    # A pg-db marker names a restore-era database (e.g. scopedelta_restore_linux_<date>_<suffix>).
    db = (root / 'pg-db').read_text().strip() if (root / 'pg-db').exists() else 'scopedelta'
    print(json.dumps([{'Image': 'sha256:synthetic-postgres', 'Config': {'Env': ['POSTGRES_DB=' + db, 'POSTGRES_USER=scopedelta_owner', 'PGDATA=/var/lib/postgresql/18/docker']}, 'Mounts': [{'Type': 'volume', 'Name': 'fixture-scopedelta_database', 'Destination': '/var/lib/postgresql'}]}]))
elif a[0] in ('stop', 'start'):
    s['containers'][a[-1]]['running'] = a[0] == 'start'
elif a[0] == 'rm':
    del s['containers'][a[-1]]
elif a[:2] in (['volume', 'rm'], ['network', 'rm']):
    del s[a[0] + 's'][a[-1]]
elif a[0] == 'run':
    if '--version' in a:
        print('postgres (PostgreSQL) 18.6')
    if '--name' in a:
        name = a[a.index('--name') + 1]
        run = a[a.index('--label') + 1].split('=', 1)[1]
        container(name, '', '', run)
elif a[0] == 'exec':
    if '--version' in a:
        print('postgres (PostgreSQL) 18.6')
    elif 'pg_dump' in a:
        sys.stdout.buffer.write(b'PGDMP synthetic verified backup')
    elif 'pg_restore' in a:
        assert sys.stdin.buffer.read().startswith(b'PGDMP')
    elif 'sh' in a:
        password = sys.stdin.read().strip()
        if password.startswith('intentionally-invalid-'):
            sys.exit(1)
    elif 'psql' in a:
        sql = sys.stdin.read()
        with (root / 'psql-targets.log').open('a') as log:
            log.write(a[a.index('-d') + 1] + '\n')
        cid = next(x for x in a[1:] if not x.startswith('-'))
        if 'PASSWORD' in sql:
            with (root / 'role-sql.log').open('a') as log:
                log.write(sql)
            if (root / 'fail-roles').exists():
                # Like psql's error context, echo the failing statements to stderr.
                sys.stderr.write('ERROR: synthetic failure\n' + sql)
                sys.exit(3)
        if 'json_build_object' in sql:
            # A drift marker changes the data seen in the new project's database only.
            sequence = 43 if (root / 'drift').exists() and cid.startswith('fixture-scopesigma-') else 42
            print('{"projects":2,"sequences":[{"id":"synthetic","change_sequence":%d}],"baselines":1}' % sequence)
        if 'SHOW password_encryption' in sql:
            print('scram-sha-256\nscopesigma_app|SCRAM\nscopesigma_owner|SCRAM\nscopesigma_purge|SCRAM')
elif a[0] == 'compose':
    project = a[a.index('-p') + 1]
    if 'config' in a:
        env_file = pathlib.Path(a[a.index('--env-file') + 1])
        assert env_file.is_file() and env_file.stat().st_mode & 0o777 == 0o600
        for _ in range(2):
            assert 'COMPOSE_PROJECT_NAME=' + project + '\n' in env_file.read_text()
        # A bad-config marker makes the target mount invalid (early config-validation failure).
        target = '/wrong-mount' if (root / 'bad-config').exists() else '/var/lib/postgresql'
        env = envfile(env_file)
        compose_file = pathlib.Path(a[a.index('-f') + 1])
        if compose_file.read_text().startswith(RELEASE_HEADER):
            # The real release Compose file, resolved like `docker compose config` would.
            config = release_config(compose_file.read_text(), env, project)
            config['services']['postgres']['volumes'][0]['target'] = target
            print(json.dumps(config))
        else:
            # Like the served compose: POSTGRES_DB comes from the environment file, default scopesigma;
            # the pilot URLs follow compose.pilot.yaml (an explicit URL key wins over the default).
            db = env.get('POSTGRES_DB', 'scopesigma')
            pilot = {
                'DATABASE_URL': env.get('PILOT_DATABASE_URL') or 'postgresql://scopesigma_app:secret@postgres:5432/' + db,
                'PURGE_DATABASE_URL': env.get('PURGE_DATABASE_URL') or 'postgresql://scopesigma_purge:secret@postgres:5432/' + db,
            }
            # An override-url marker stands in for a private Compose override that sets a literal URL.
            override = root / 'override-url'
            migrate = {'environment': {'DATABASE_URL': override.read_text().strip()}} if override.exists() else {}
            print(json.dumps({'services': {'postgres': {'image': 'sha256:synthetic-postgres', 'environment': {'POSTGRES_DB': db}, 'volumes': [{'type': 'volume', 'source': 'database', 'target': target}]}, 'migrate': migrate, 'pilot': {'environment': pilot}}, 'volumes': {'database': {'name': project + '_database'}, 'backups': {'name': project + '_backups'}}, 'networks': {'default': {'name': project + '_default'}}}))
    elif 'wait' in a:
        pass
    elif 'up' in a:
        container(project + '-' + a[-1], project, a[-1])
        s['networks'][project + '_default'] = {'com.docker.compose.project': project}
    else:
        raise AssertionError(a)
else:
    raise AssertionError(a)
save()
