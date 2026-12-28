import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";
import { platformCasesUnavailable } from "../../config/test-platform-selection";
import { LIVE_PROJECT } from "./live-compose-project";

const platformCasesSkipped = platformCasesUnavailable("src/verification/load-test-launcher.test.ts", "real child process cleanup (three cases)");

// Exercises scripts/dev/load-test.py in-process with a fake docker: every refusal exits 2 with its specific message
// before any writing docker call (exec/run); the positive path sets the marker on the proven postgres id over the
// local socket, repeats the full proofs around the run, then clears it; replacement, signal, stop and clear-failure paths.
const harness = String.raw`
import copy, importlib.util, io, json, os, re, signal, tempfile
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch
spec = importlib.util.spec_from_file_location('launcher', 'scripts/dev/load-test.py')
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
P, DB = 'scopesigma-dev-test', 'scopesigma_restore_x'
NET = P + '_default'
URL = 'postgresql://admin:secret@postgres:5432/' + DB
APP = 'postgresql://app:secret@postgres:5432/' + DB

def worktree(env='# scopesigma-isolated-dev-env\nCOMPOSE_PROJECT_NAME=' + P + '\nSCOPESIGMA_PORT=3401\n', git=True):
    root = Path(tempfile.mkdtemp())
    if git: (root / '.git').write_text('gitdir: elsewhere\n')
    if env is not None: (root / '.env').write_text(env)
    return root

def container(cid, service, project=P, aliases=None, env=None, mounts=None):
    return {'Id': cid, 'Name': '/' + project + '-' + service + '-1', 'Config': {'Labels': {'com.docker.compose.project': project, 'com.docker.compose.service': service}, 'Env': env or []},
            'State': {'Running': True}, 'Mounts': mounts or [], 'HostConfig': {'NetworkMode': NET, 'ExtraHosts': [], 'Dns': None},
            'NetworkSettings': {'Networks': {NET: {'Aliases': [project + '-' + service + '-1', service] if aliases is None else aliases, 'DNSNames': [cid]}}}}

ROOT, OUT = worktree(), tempfile.mkdtemp()
ARGV = ['--database', DB, '--out', OUT, '--', '--users', '2', '--project', '01a00000-0000-7000-8000-000000000001']
SERVICE = {'networks': {'default': None}}
STATE = {
    'config': {'name': P, 'volumes': {'scopesigma_postgres19_data': {'name': P + '_scopesigma_postgres19_data'}}, 'networks': {'default': {'name': NET}},
               'services': {'postgres': {**SERVICE, 'volumes': [{'type': 'volume', 'source': 'scopesigma_postgres19_data'}]}, 'pilot': dict(SERVICE),
                            'operations': {**SERVICE, 'image': P + '-operations:local'}}},
    'ps': {'postgres': 'pg\n', 'pilot': 'pi\n'},
    'inspect': {'pg': container('pg', 'postgres', mounts=[{'Type': 'volume', 'Name': P + '_scopesigma_postgres19_data'}]),
                'pi': container('pi', 'pilot', env=['NODE_ENV=production', 'DATABASE_URL=' + APP])},
    'networks': {NET: {'Labels': {'com.docker.compose.project': P}, 'Containers': {'pg': {}, 'pi': {}}}},
    'driver': 3, 'hooks': {}, 'fail_clear': False, 'stop': 'ok', 'alive': [], 'spawn_signal': False, 'spawn_fail': False, 'hang': False, 'survivor': 0, 'unkillable': False,
}

def replace(service, old, new):
    def change(state):
        state['inspect'][new] = dict(copy.deepcopy(state['inspect'][old]), Id=new)
        state['ps'][service] = new + '\n'
    return change

def attempt(change=None, argv=ARGV, env=None, root=ROOT):
    state = copy.deepcopy(STATE)
    if change: change(state)
    calls = []
    def hook(event):
        if event in state['hooks']: state['hooks'].pop(event)(state)
    class Process:
        pid = 4242
        def __init__(self, args, env):
            self.args, self.done = args, False
            calls.append(('run', args[4 + len(m.FILES):], None, env))
        def poll(self): return 0 if self.done else None
        def wait(self, timeout=None):
            calls.append(('client-wait', timeout, None, None))
            if self.done: return 0
            if timeout is not None and state['hang']:
                raise m.subprocess.TimeoutExpired('docker', timeout)
            hook('run')
            if state['driver'] == 'crash': raise RuntimeError('driver crashed')
            if state['driver'] == 'sigterm': os.kill(os.getpid(), signal.SIGTERM)
            if state['driver'] == 'ctrl-c': raise KeyboardInterrupt()
            self.done = True
            return state['driver']
    def signal_group(process, sig):
        # The outer client exits on SIGTERM (unless it hangs); a surviving plugin answers 'alive' to probes until SIGKILL.
        calls.append(('group-signal', int(sig), None, None))
        if sig == signal.SIGKILL and not state['unkillable']: state['survivor'] = 0; process.done = True
        if sig == signal.SIGTERM and not state['hang']: process.done = True
        if sig == 0:
            if state['survivor'] > 0: state['survivor'] -= 1; return True
            return not process.done
        return True
    def start(args, env):
        if state['spawn_fail']: raise OSError('spawn failed')
        assert args[:4] == ['docker', 'compose', '-p', P] and args[4:4 + len(m.FILES)] == m.FILES, args
        # Signals are blocked while the client is spawned and registered.
        assert {signal.SIGINT, signal.SIGTERM, signal.SIGHUP} <= signal.pthread_sigmask(signal.SIG_BLOCK, []), 'signals not blocked at spawn'
        if state['spawn_signal']: os.kill(os.getpid(), signal.SIGTERM)
        return Process(args, env)
    def run(args, capture=True, input=None, env=None):
        if args[:2] == ['docker', 'inspect']:
            calls.append(('inspect', args[2], None, None))
            return json.dumps([state['inspect'][args[2]]])
        if args[:3] == ['docker', 'network', 'inspect']:
            calls.append(('network', args[3], None, None)); hook('network')
            return json.dumps([state['networks'][args[3]]])
        if args[:3] == ['docker', 'network', 'ls']:
            calls.append(('network-ls', None, None, None))
            return '\n'.join(['bridge', 'host', *state['networks']]) + '\n'
        if args[:2] in (['docker', 'stop'], ['docker', 'rm']):
            calls.append((args[1], args[-1], None, None))
            if args[1] == 'stop' and state['stop'] == 'fail': raise RuntimeError('stop failed')
            return ''
        if args[:3] == ['docker', 'ps', '-a']:
            calls.append(('ps-a', args[4], None, None))
            if state['alive']: return state['alive'].pop(0)
            return {'ok': '', 'fail': 'running\n'}[state['stop']]
        if args[:3] == ['docker', 'exec', '-i']:
            assert args[4:] == ['sh', '-c', m.PSQL], args
            calls.append(('exec', args[3], input, None))
            if 'IS NULL' in input and state['fail_clear']: raise RuntimeError('exec failed')
            hook('mark' if 'IS NULL' not in input else 'clear')
            return ''
        assert args[:4] == ['docker', 'compose', '-p', P] and args[4:4 + len(m.FILES)] == m.FILES, args
        rest = args[4 + len(m.FILES):]
        calls.append((rest[0], rest, input, env))
        if rest[0] == 'config': return json.dumps(state['config'])
        if rest[:2] == ['ps', '-q']: return state['ps'][rest[2]]
        raise AssertionError(rest)
    environ = {'PATH': '/usr/bin', 'LOAD_TEST_DATABASE_URL': URL} if env is None else env
    with patch.object(m, 'run', run), patch.object(m, 'start', start), patch.object(m, 'signal_group', signal_group), patch.object(m.time, 'sleep', lambda _s: None), redirect_stderr(io.StringIO()) as err, redirect_stdout(io.StringIO()):
        try: code = m.main(argv, environ, root)
        except SystemExit as exit: code = exit.code
    assert URL not in err.getvalue() and 'secret' not in err.getvalue()
    attempt.err = err.getvalue()
    return code, calls

def writes(calls): return [c[0] for c in calls if c[0] in ('exec', 'run')]

def refused(name, expected, **kwargs):
    code, calls = attempt(**kwargs)
    assert code == 2, (name, code)
    # The specific guard refused, not an earlier one for the wrong reason or an incidental crash.
    assert ('refused: ' + expected) in attempt.err, (name, expected, attempt.err)
    assert not writes(calls), (name, calls)

def setter(path, value):
    def change(state):
        target = state
        for key in path[:-1]: target = target[key]
        target[path[-1]] = value
    return change

ENV_REFUSED = 'isolated .env'
for marker in m.SERVED_MARKERS:
    (ROOT / marker).write_text('')
    refused('served marker', 'never run in the served checkout')
    (ROOT / marker).unlink()
    (ROOT / marker).symlink_to(ROOT / 'absent')
    refused('dangling served marker', 'never run in the served checkout')
    (ROOT / marker).unlink()
alias = ROOT.parent / (ROOT.name + '-alias'); alias.symlink_to(ROOT)
for served in (str(ROOT) + '/', str(alias), str(ROOT / 'other' / '..')):
    refused('served override', 'never run in the served checkout', env={'LOAD_TEST_DATABASE_URL': URL, 'SCOPESIGMA_SERVED_CHECKOUTS': str(ROOT / 'unrelated') + ':' + served})
alias.unlink()
refused('old override name only', 'SCOPEDELTA_SERVED_CHECKOUTS was renamed in v0.4.0', env={'SCOPEDELTA_SERVED_CHECKOUTS': str(ROOT)})
refused('relative override', 'SCOPESIGMA_SERVED_CHECKOUTS requires colon-separated absolute paths', env={'SCOPESIGMA_SERVED_CHECKOUTS': 'relative'})
refused('no .git file', 'run only in a linked task worktree', root=worktree(git=False))
refused('missing .env', ENV_REFUSED, root=worktree(env=None))
refused('unmarked .env', ENV_REFUSED, root=worktree(env='COMPOSE_PROJECT_NAME=' + P + '\nSCOPESIGMA_PORT=3401\n'))
refused('live project', ENV_REFUSED, root=worktree(env='# scopesigma-isolated-dev-env\nCOMPOSE_PROJECT_NAME=${LIVE_PROJECT}\nSCOPESIGMA_PORT=3401\n'))
refused('unsafe project', ENV_REFUSED, root=worktree(env="# scopesigma-isolated-dev-env\nCOMPOSE_PROJECT_NAME=scopesigma-dev-x'y\nSCOPESIGMA_PORT=3401\n"))
refused('port 3000', ENV_REFUSED, root=worktree(env='# scopesigma-isolated-dev-env\nCOMPOSE_PROJECT_NAME=' + P + '\nSCOPESIGMA_PORT=3000\n'))
for key in ('COMPOSE_FILE', 'COMPOSE_PROJECT_NAME', 'DOCKER_HOST', 'DOCKER_CONTEXT'):
    refused('inherited ' + key, 'unset inherited Compose/Docker overrides', env={'LOAD_TEST_DATABASE_URL': URL, key: 'x'})
for db in ('scopesigma', 'scopesigma_restore_', 'scopesigma_restore_X', 'scopesigma_restore_x;drop', 'scopesigma_m2b_test'):
    refused('bad --database ' + db, '--database must match', argv=['--database', db, '--out', OUT, '--'])
code, calls = attempt(argv=['--out', OUT])
assert code == 2 and not writes(calls) and 'required' in attempt.err, attempt.err
refused('missing --out dir', '--out must be an existing host directory', argv=['--database', DB, '--out', OUT + '/missing', '--'])
for bad in (':', ','):
    weird = Path(tempfile.mkdtemp(suffix=bad + 'x'))
    refused('--out with ' + bad, '--out must be an existing host directory', argv=['--database', DB, '--out', str(weird), '--'])
for args in (['--base-url', 'http://pilot:3000'], ['--base-url=http://pilot:3000']):
    refused('user --base-url', '--base-url is fixed', argv=['--database', DB, '--out', OUT, '--', *args])
LT_URL = 'LOAD_TEST_DATABASE_URL must use host postgres'
refused('missing LOAD_TEST_DATABASE_URL', LT_URL, env={'PATH': '/usr/bin'})
for url in (URL.replace(DB, 'scopesigma_restore_other'), URL.replace('@postgres', '@db.home.arpa'), URL + '?host=live', 'mysql://u@postgres/' + DB):
    refused('LOAD_TEST_DATABASE_URL ' + url, LT_URL, env={'LOAD_TEST_DATABASE_URL': url})
# Compose configuration.
refused('config name', 'compose project name refused', change=setter(['config', 'name'], '${LIVE_PROJECT}'))
refused('external volume', 'compose volumes must be project-owned', change=setter(['config', 'volumes', 'scopesigma_postgres19_data', 'external'], True))
refused('foreign-named volume', 'compose volumes must be project-owned', change=setter(['config', 'volumes', 'scopesigma_postgres19_data', 'name'], '${LIVE_PROJECT}_scopesigma_postgres_data'))
refused('external network', 'compose networks must be project-owned', change=setter(['config', 'networks', 'default', 'external'], True))
refused('foreign-named network', 'compose networks must be project-owned', change=setter(['config', 'networks', 'default', 'name'], '${LIVE_PROJECT}_default'))
refused('extra network', 'compose networks must be project-owned', change=setter(['config', 'networks', 'live'], {'name': 'scopesigma-live', 'external': True}))
for service in ('operations', 'pilot', 'postgres'):
    for key, value in (('network_mode', 'host'), ('extra_hosts', ['pilot=10.0.0.1']), ('links', ['live:postgres']), ('external_links', ['live-db:postgres']), ('dns', ['10.0.0.53']), ('dns_search', ['example.test']), ('dns_opt', ['ndots:5'])):
        refused(service + ' ' + key, service + ' must not set ' + key, change=setter(['config', 'services', service, key], value))
    refused(service + ' undeclared network', service + ' must use only project networks', change=setter(['config', 'services', service, 'networks'], {'default': None, 'live': None}))
for mounts in ([{'type': 'bind', 'source': '/srv/live'}], [{'type': 'volume', 'source': 'other_volume'}]):
    refused('config postgres mount', 'postgres data must be a project-owned named volume', change=setter(['config', 'services', 'postgres', 'volumes'], mounts))
refused('foreign operations image', 'operations image must belong to the project', change=setter(['config', 'services', 'operations', 'image'], 'scopesigma-operations:local'))
# Running containers.
refused('postgres label', 'postgres container label refused', change=setter(['inspect', 'pg', 'Config', 'Labels', 'com.docker.compose.project'], '${LIVE_PROJECT}'))
refused('pilot label', 'pilot container label refused', change=setter(['inspect', 'pi', 'Config', 'Labels', 'com.docker.compose.project'], '${LIVE_PROJECT}'))
refused('service label', 'pilot container label refused', change=setter(['inspect', 'pi', 'Config', 'Labels', 'com.docker.compose.service'], 'app'))
refused('two postgres containers', 'exactly one running postgres container', change=setter(['ps', 'postgres'], 'pg\npg\n'))
refused('no pilot container', 'exactly one running pilot container', change=setter(['ps', 'pilot'], ''))
refused('pilot stopped', 'pilot container is not running', change=setter(['inspect', 'pi', 'State', 'Running'], False))
LIVE_VOLUME = {'Type': 'volume', 'Name': '${LIVE_PROJECT}_scopesigma_postgres_data'}
OWN_VOLUME = {'Type': 'volume', 'Name': P + '_scopesigma_postgres19_data'}
for mounts in ([LIVE_VOLUME], [{'Type': 'bind', 'Source': '/srv/live'}], [], [OWN_VOLUME, LIVE_VOLUME], [OWN_VOLUME, {'Type': 'bind', 'Source': '/srv/live'}]):
    refused('foreign volume', 'postgres data mounts must be project-owned', change=setter(['inspect', 'pg', 'Mounts'], mounts))
for env in (['DATABASE_URL=' + APP.replace(DB, 'scopesigma')], ['DATABASE_URL=' + APP.replace('@postgres', '@live-db')], ['DATABASE_URL=' + APP + '?host=live-db'], []):
    refused('pilot DATABASE_URL', 'pilot DATABASE_URL must use host postgres', change=setter(['inspect', 'pi', 'Config', 'Env'], env))
# Runtime endpoints.
for cid, service in (('pg', 'postgres'), ('pi', 'pilot')):
    for networks in ({NET: {}, 'bridge': {}}, {'${LIVE_PROJECT}_default': {}}, {}):
        refused(service + ' foreign network', service + ' must be attached only to project networks', change=setter(['inspect', cid, 'NetworkSettings', 'Networks'], networks))
    refused(service + ' ExtraHosts', service + ' container must not set extra hosts', change=setter(['inspect', cid, 'HostConfig', 'ExtraHosts'], ['postgres:10.0.0.1']))
    refused(service + ' Dns', service + ' container must not set extra hosts or DNS', change=setter(['inspect', cid, 'HostConfig', 'Dns'], ['10.0.0.53']))
    refused(service + ' DnsSearch', service + ' container must not set DNS search domains', change=setter(['inspect', cid, 'HostConfig', 'DnsSearch'], ['example.test']))
    refused(service + ' DnsOptions', service + ' container must not set DNS search domains or options', change=setter(['inspect', cid, 'HostConfig', 'DnsOptions'], ['ndots:5']))
    for mode in ('host', 'container:live'):
        refused(service + ' ' + mode, service + ' container network mode refused', change=setter(['inspect', cid, 'HostConfig', 'NetworkMode'], mode))
refused('foreign network label', 'network ' + NET + ' must belong to the project', change=setter(['networks', NET, 'Labels'], {}))
def attach(cid, info):
    def change(state):
        state['inspect'][cid] = info
        state['networks'][NET]['Containers'][cid] = {}
    return change
refused('foreign container on network', 'a foreign container is attached', change=attach('live', container('live', 'postgres', project='${LIVE_PROJECT}')))
refused('unlabelled container on network', 'a foreign container is attached', change=attach('x', dict(container('x', 'other'), Config={'Labels': {}})))
refused('duplicate postgres alias', 'another container answers to postgres', change=attach('dup', container('dup', 'recovery-postgres', aliases=['recovery-postgres', 'postgres'])))
refused('duplicate pilot DNS name', 'another container answers to pilot', change=attach('dup', dict(container('dup', 'app'), NetworkSettings={'Networks': {NET: {'Aliases': ['app'], 'DNSNames': ['pilot']}}})))
refused('container named postgres', 'another container answers to postgres', change=attach('dup', dict(container('dup', 'app'), Name='/postgres')))
# psql destination: libpq connection defaults in the postgres container are refused before any exec.
for key in m.PG_REDIRECT:
    refused('postgres env ' + key, 'postgres container must not set libpq connection defaults', change=setter(['inspect', 'pg', 'Config', 'Env'], ['PGDATA=/var/lib/postgresql/data', key + '=live-db']))
# Networks only operations would join, or that nobody joins: declared networks are inspected too.
TOOLS = P + '_tools'
def tools(service_nets=None, container=None):
    def change(state):
        state['config']['networks']['tools'] = {'name': TOOLS}
        if service_nets: state['config']['services']['operations']['networks'] = service_nets
        state['networks'][TOOLS] = {'Labels': {'com.docker.compose.project': P}, 'Containers': {}}
        if container:
            state['inspect'][container['Id']] = container
            state['networks'][TOOLS]['Containers'][container['Id']] = {}
    return change
def on_tools(info, aliases):
    return dict(info, NetworkSettings={'Networks': {TOOLS: {'Aliases': aliases, 'DNSNames': []}}})
refused('operations on a network pilot did not join', 'operations must use only networks the proven pilot container is attached to', change=tools({'default': None, 'tools': None}))
refused('pilot alias on a declared network', 'another container answers to pilot on network ' + TOOLS, change=tools(container=on_tools(container('evil', 'app'), ['pilot'])))
refused('foreign container on a declared network', 'a foreign container is attached to network ' + TOOLS, change=tools(container=on_tools(container('live', 'pilot', project='${LIVE_PROJECT}'), ['pilot'])))
# A further project container without those names is fine (operations/app); proven below by the positive path with an extra container.

# Positive path: proofs, marker set on the proven postgres id, full proofs repeated, driver run, proofs again, marker cleared.
# PGDATA is allowed; a declared network that does not exist at runtime is skipped.
def positive(state):
    attach('app', container('app', 'app'))(state)
    state['inspect']['pg']['Config']['Env'] = ['PGDATA=/var/lib/postgresql/data', 'POSTGRES_USER=scopesigma']
    state['config']['networks']['spare'] = {'name': P + '_spare'}
code, calls = attempt(positive)
assert code == 3, (code, attempt.err)
kinds = [c[0] for c in calls]
idx = [i for i, k in enumerate(kinds) if k in ('exec', 'run')]
assert [kinds[i] for i in idx] == ['exec', 'run', 'exec'], kinds
assert calls[idx[0]][1] == 'pg' and calls[idx[2]][1] == 'pg', calls
for i in (idx[0], idx[2]):
    assert kinds[i - 2:i] == ['ps', 'inspect'] and calls[i - 1][1] == 'pg', kinds
# The full proofs (config, both identities, network listing and inspection) right before and right after the run.
# After a normal client exit the launcher first confirms the --rm run container is gone.
assert kinds[idx[1] + 1:idx[1] + 4] == ['client-wait', 'group-signal', 'ps-a'] and calls[idx[1] + 2][1] == 0, kinds
for segment in (calls[idx[0] + 1:idx[1]], calls[idx[1] + 4:idx[2]]):
    seen = [c[0] for c in segment]
    assert seen[0] == 'config' and 'network-ls' in seen and ('network', NET, None, None) in segment, seen
    assert [c[1] for c in segment if c[0] == 'inspect'][:2] == ['pg', 'pi'], segment
assert not any(c[0] == 'network' and c[1] == P + '_spare' for c in calls) and not any(c[0] in ('stop', 'rm') or (c[0] == 'group-signal' and c[1] != 0) for c in calls), calls
match = re.fullmatch(r"COMMENT ON DATABASE scopesigma_restore_x IS 'scopesigma-load-test:scopesigma-dev-test:([0-9a-f]{32})';", calls[idx[0]][2])
assert match, calls[idx[0]][2]
run_args, run_env = calls[idx[1]][1], calls[idx[1]][3]
assert run_env['LOAD_TEST_NONCE'] == match.group(1) and run_env['LOAD_TEST_DATABASE_URL'] == URL
assert match.group(1) not in ' '.join(run_args) and 'LOAD_TEST_NONCE' in run_args and 'COMPOSE_PROJECT_NAME=' + P in run_args and 'LOAD_TEST_DATABASE_URL' in run_args
run_name = run_args[run_args.index('--name') + 1]
assert re.fullmatch(P + r'-load-test-[0-9a-f]{12}', run_name) and match.group(1)[:12] not in run_name, run_args
assert URL not in ' '.join(run_args)
assert run_args[run_args.index('operations'):] == ['operations', 'pnpm', 'load:test', '--', '--base-url', 'http://pilot:3000', *ARGV[ARGV.index('--') + 1:]], run_args
assert calls[idx[2]][2] == 'COMMENT ON DATABASE scopesigma_restore_x IS NULL;'
# A fresh nonce per run.
assert attempt()[1][idx[0]][2] != calls[idx[0]][2]
def stopped_then_cleared(calls):
    kinds = [c[0] for c in calls]
    name = [c[1] for c in calls if c[0] == 'run'][0]
    name = name[name.index('--name') + 1]
    r, stop = kinds.index('run'), kinds.index('stop')
    # The client group is signalled and the outer client waited for, and the group confirmed empty, before docker stop.
    term = calls.index(('group-signal', int(signal.SIGTERM), None, None), r)
    waited = [i for i in range(term, stop) if kinds[i] == 'client-wait']
    probe = [i for i in range(term, stop) if calls[i] == ('group-signal', 0, None, None)]
    assert term < stop and waited and probe and waited[0] < probe[-1] < stop and calls[stop][1] == name, calls
    assert kinds[stop + 1:stop + 3] == ['ps-a', 'rm'] and calls[stop + 1][1] == 'name=^/' + name + '$' and calls[stop + 2][1] == name, calls
    assert kinds[-1] == 'exec' and calls[-1][2].endswith('IS NULL;') and kinds.index('exec', r) > stop, calls
# SIGTERM (SIGHUP alike), Ctrl-C or a crash during the run: the named run container is stopped and confirmed before the marker is cleared.
for failure, kind in (('sigterm', 'Terminated'), ('ctrl-c', 'KeyboardInterrupt'), ('crash', 'RuntimeError')):
    code, calls = attempt(setter(['driver'], failure))
    assert code == 2 and 'type=' + kind in attempt.err and writes(calls) == ['exec', 'run', 'exec'], (failure, attempt.err, calls)
    stopped_then_cleared(calls)
assert signal.getsignal(signal.SIGTERM) is not m.terminate and signal.getsignal(signal.SIGHUP) is not m.terminate and signal.getsignal(signal.SIGINT) is not m.deferred
# A SIGTERM arriving while the client is spawned is held until it is registered, then stops the named container.
code, calls = attempt(setter(['spawn_signal'], True))
assert code == 2 and 'type=Terminated' in attempt.err, (attempt.err, calls)
stopped_then_cleared(calls)
# The compose client killed (negative status) or the run container outliving a normal client exit: exit 2, container stopped, marker cleared.
for name, change in (('client killed', setter(['driver'], -9)), ('container outlives client', lambda s: (setter(['driver'], 0)(s), setter(['alive'], ['running\n'])(s)))):
    code, calls = attempt(change)
    kinds = [c[0] for c in calls]
    r = kinds.index('run')
    assert code == 2 and 'ended abnormally' in attempt.err, (name, attempt.err)
    assert (kinds[r + 1:r + 4] == ['client-wait', 'group-signal', 'ps-a'] or name == 'client killed') and 'stop' in kinds[r:] and kinds.index('stop', r) < max(i for i, k in enumerate(kinds) if k == 'exec'), (name, kinds)
    assert calls[-1][0] == 'exec' and calls[-1][2].endswith('IS NULL;'), (name, calls)
# The outer client hangs on SIGTERM and a plugin survives: wait times out, the group is SIGKILLed and confirmed empty before docker stop.
code, calls = attempt(lambda s: (setter(['driver'], 'sigterm')(s), setter(['hang'], True)(s), setter(['survivor'], 40)(s)))
kinds = [c[0] for c in calls]
kill = calls.index(('group-signal', int(signal.SIGKILL), None, None))
assert code == 2 and ('client-wait', 15, None, None) in calls and kill < kinds.index('stop') and calls[-1][2].endswith('IS NULL;'), (attempt.err, calls)
assert 'NOT confirmed stopped' not in attempt.err, attempt.err
# A plugin that survives even SIGKILL: never confirmed, loud message, exit 2.
code, calls = attempt(lambda s: (setter(['driver'], 'sigterm')(s), setter(['hang'], True)(s), setter(['survivor'], 10**6)(s), setter(['unkillable'], True)(s)))
assert code == 2 and 'NOT confirmed stopped' in attempt.err, attempt.err
# A group member left after a normal client exit: exit 2, group quiesced, container stopped, marker cleared.
code, calls = attempt(lambda s: (setter(['driver'], 0)(s), setter(['survivor'], 1)(s)))
assert code == 2 and 'left a group member' in attempt.err and 'stop' in [c[0] for c in calls] and calls[-1][2].endswith('IS NULL;'), (attempt.err, calls)
# Spawn failure (no process): the named container is still stopped and confirmed, the marker cleared, exit 2.
code, calls = attempt(setter(['spawn_fail'], True))
kinds = [c[0] for c in calls]
assert code == 2 and 'type=OSError' in attempt.err and kinds[-6:] == ['stop', 'ps-a', 'rm', 'ps', 'inspect', 'exec'] and 'run' not in kinds, (attempt.err, kinds)
# Failure to stop the run container: loud message, exit 2, marker clear still attempted.
code, calls = attempt(lambda s: (setter(['driver'], 'sigterm')(s), setter(['stop'], 'fail')(s)))
assert code == 2 and 'NOT confirmed stopped' in attempt.err and 'docker stop ' + P + '-load-test-' in attempt.err and calls[-1][2].endswith('IS NULL;'), (attempt.err, calls)
# Lost acknowledgement of the marker write: the clear is still attempted.
def lost_ack(state):
    def fail(_state): raise RuntimeError('ack lost')
    state['hooks']['mark'] = fail
code, calls = attempt(lost_ack)
assert code == 2 and writes(calls) == ['exec', 'exec'] and calls[-1][2].endswith('IS NULL;'), calls
# Marker-clear failure: exit 2 with the NOT cleared instruction (explicit -p), even after a successful driver run.
code, calls = attempt(setter(['fail_clear'], True))
assert code == 2 and 'marker NOT cleared' in attempt.err and 'docker compose -p ' + P + ' exec' in attempt.err and writes(calls) == ['exec', 'run', 'exec'], (attempt.err, calls)
# Replacement between the proofs and the marker write: refused, nothing written.
def at(event, change):
    def install(state): state['hooks'][event] = change
    return install
refused('postgres replaced before marker', 'postgres container was replaced since its proof', change=at('network', replace('postgres', 'pg', 'pg2')))
assert '(no write was sent)' in attempt.err
# Replacement or a topology change between marker and run: refused, marker cleared on the proven container, nothing run.
MARKED = '(marker was written on the proven task database; no workload write was sent)'
for name, change, expected in (('pilot replaced', replace('pilot', 'pi', 'pi2'), 'pilot container was replaced since its proof'),
                               ('pilot alias attached', attach('dup', container('dup', 'app', aliases=['pilot'])), 'another container answers to pilot'),
                               ('operations network changed', setter(['config', 'services', 'operations', 'network_mode'], 'host'), 'operations must not set network_mode')):
    code, calls = attempt(at('mark', change))
    assert code == 2 and ('refused: ' + expected) in attempt.err and attempt.err.rstrip().endswith(MARKED) and writes(calls) == ['exec', 'exec'] and calls[-1][1] == 'pg', (name, attempt.err, calls)
code, calls = attempt(at('mark', replace('postgres', 'pg', 'pg2')))
assert code == 2 and 'replaced' in attempt.err and 'marker NOT cleared' in attempt.err and writes(calls) == ['exec'], (attempt.err, calls)
# Replacement during the run: warning, exit 2 (even with a driver success), marker still cleared.
code, calls = attempt(lambda s: (setter(['driver'], 0)(s), at('run', replace('pilot', 'pi', 'pi2'))(s)))
assert code == 2 and 'isolation proof failed after the run (pilot container was replaced' in attempt.err and writes(calls) == ['exec', 'run', 'exec'], (attempt.err, calls)
print('PASS')
`;

const realProcessHarness = String.raw`
import ctypes, importlib.util, os, signal, tempfile
from pathlib import Path
spec = importlib.util.spec_from_file_location('launcher', 'scripts/dev/load-test.py')
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
# Real process semantics: wait for a live child and installed signal handlers.
# The old shell (sleep 60 & read line; wait) could die between fork and wait, leaving
# an orphan/zombie whose disappearance depended on the host/container PID 1.
# The controller now reaps its child; only the child's group-delivered SIGTERM
# can release it. This still proves session/group setup and stdin closure.
import subprocess, sys, time
# Linux quality containers may have a non-reaping PID 1. Adopt any descendant
# whose controller dies so even the bounded fallback can reap, not orphan, it.
assert ctypes.CDLL(None, use_errno=True).prctl(36, 1, 0, 0, 0) == 0, 'subreaper setup failed'
mode = sys.argv[1]
def group_exists(pid):
    try: os.killpg(pid, 0); return True
    except ProcessLookupError: return False

def children(pid):
    try: return [int(value) for value in Path(f'/proc/{pid}/task/{pid}/children').read_text().split()]
    except FileNotFoundError: return []

def signal_children(pid, sig):
    for child in children(pid):
        try: os.kill(child, sig)
        except ProcessLookupError: pass

def cleanup(real):
    # Leave the controller alive to reap its child first. A stuck child gets a
    # bounded escalation; only after that do we terminate a stuck controller.
    if real.poll() is None:
        for sig in (signal.SIGTERM, signal.SIGKILL):
            signal_children(real.pid, sig)
            try: real.wait(timeout=0.15); break
            except subprocess.TimeoutExpired: pass
    if real.poll() is None:
        real.kill()
    # A controller killed during fork/registration can leave adopted children.
    # Reap the controller and then any adopted children in the same bounded
    # loop. A slow controller exit must never skip descendant cleanup.
    until = time.monotonic() + 0.5
    adopted = 0
    while group_exists(real.pid) and time.monotonic() < until:
        try: os.killpg(real.pid, signal.SIGKILL)
        except ProcessLookupError: pass
        if real.poll() is not None:
            while True:
                try: pid, _ = os.waitpid(-real.pid, os.WNOHANG)
                except ChildProcessError: break
                if pid == 0: break
                adopted += 1
        time.sleep(0.005)
    assert real.poll() is not None, 'controller survived deadline cleanup'
    assert not group_exists(real.pid), 'group member survived deadline cleanup'
    return adopted

with tempfile.TemporaryDirectory() as directory:
    ready, stopped = Path(directory) / 'ready', Path(directory) / 'stopped'
    child_code = """import pathlib, signal, sys
signal.signal(signal.SIGTERM, lambda *_: (pathlib.Path(sys.argv[1]).write_text('SIGTERM'), sys.exit(0)))
print('ready', flush=True)
signal.pause()
"""
    controller = """import os, pathlib, signal, subprocess, sys
signal.signal(signal.SIGTERM, lambda *_: None)
assert sys.stdin.read() == '', 'stdin is not closed'
child = subprocess.Popen([sys.executable, '-I', '-c', sys.argv[3], sys.argv[2]], stdout=subprocess.PIPE, text=True)
assert child.stdout.readline().strip() == 'ready'
ready = pathlib.Path(sys.argv[1]); temporary = ready.with_suffix('.tmp')
temporary.write_text(str(child.pid)); os.replace(temporary, ready)
sys.exit(child.wait())
"""
    spawning, interrupted = False, False
    def deadline(*_):
        global interrupted
        if spawning: interrupted = True
        else: raise TimeoutError('real process-group proof exceeded its deadline')
    previous_alarm = signal.signal(signal.SIGALRM, deadline)
    previous_term = signal.signal(signal.SIGTERM, deadline)
    signal.setitimer(signal.ITIMER_REAL, 4)
    real = None
    deadline_seen = False
    try:
        # Defer interruption until the spawned group has an owned handle. Do
        # not block OS signals here: the child must inherit an unblocked mask.
        spawning = True
        try:
            real = m.start([sys.executable, '-I', '-c', controller, str(ready), str(stopped), child_code], dict(os.environ))
        finally:
            spawning = False
        if interrupted: raise TimeoutError('deadline expired while spawning the process group')
        while not ready.exists():
            assert real.poll() is None, 'controller exited before its child was ready'
            time.sleep(0.01)
        child_pid = int(ready.read_text())
        assert os.getpgid(real.pid) == real.pid and os.getsid(real.pid) == real.pid, 'client not in its own session/group'
        assert os.getpgid(child_pid) == real.pid, 'child not in client group'
        if mode == 'adopted':
            # Prove fallback when the controller dies before reaping its child.
            real.kill(); real.wait(timeout=0.2)
        if mode != 'normal': os.kill(os.getpid(), signal.SIGALRM)
        assert m.quiesce(real) is True and real.returncode == 0, 'group not quiesced/reaped'
        assert stopped.read_text() == 'SIGTERM', 'child did not receive group signal'
        assert not group_exists(real.pid), 'group member survived'
    except TimeoutError:
        if mode == 'normal': raise
        deadline_seen = True
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, previous_alarm)
        # A Node watchdog asks for cleanup with SIGTERM, never kills this
        # supervisor before it has had the chance to reap the separate group.
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        if real is not None:
            adopted = cleanup(real)
        signal.signal(signal.SIGTERM, previous_term)
    if mode != 'normal':
        assert deadline_seen, 'deadline path was not exercised'
        assert not group_exists(real.pid), 'group survived the deadline path'
        if mode == 'deadline':
            assert real.returncode == 0 and stopped.read_text() == 'SIGTERM', 'child was not reaped before controller exit'
        else:
            assert adopted == 1, 'orphan child was not adopted and reaped'
print('PASS')
`;

function prove(source: string, args: string[] = []) {
  const proof = spawnSync("python3", ["-I", "-c", source, ...args], { encoding: "utf8", timeout: 4500, killSignal: "SIGTERM" });
  expect(proof.error).toBeUndefined();
  expect(proof.status, proof.stderr).toBe(0);
  expect(proof.stdout.trim()).toBe("PASS");
}
it("load-test launcher refuses every unproven target before any write and uses a single-use marker", () => {
  prove(harness);
});
it.skipIf(platformCasesSkipped)("load-test launcher quiesces a ready process group and reaps its child", () => {
  prove(realProcessHarness, ["normal"]);
});
it.skipIf(platformCasesSkipped).each(["deadline", "adopted"])("load-test launcher reaps the entire owned group on %s cleanup", mode => {
  prove(realProcessHarness, [mode]);
});
