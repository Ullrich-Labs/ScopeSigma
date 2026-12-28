import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assertResilienceIsolationMarker } from "./resilience-isolation";

const fixtureDb = vi.hoisted(() => ({ query: vi.fn(), end: vi.fn(), writer: vi.fn() }));
vi.mock("../db/client", () => ({
  getDatabasePool: () => ({ query: fixtureDb.query, end: fixtureDb.end }),
  getDatabase: fixtureDb.writer,
}));
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); vi.clearAllMocks(); });

const project = "scopesigma-dev-test_1", nonce = "0123456789abcdef0123456789abcdef";
const marker = `scopesigma-resilience-drill:${project}:${nonce}`;

describe("resilience fixture isolation proof", () => {
  it("accepts only the exact project/nonce marker", () => {
    expect(() => assertResilienceIsolationMarker(marker, project, nonce)).not.toThrow();
  });

  it.each([undefined, null, "", marker + "\n", marker.replace(project, "scopesigma-dev-other"), marker.replace(nonce, "f".repeat(32)),
    marker.replace("resilience-drill", "load-test")])("refuses missing or wrong marker %j", comment => {
    expect(() => assertResilienceIsolationMarker(comment, project, nonce)).toThrow("isolated database marker");
  });

  it.each(["", "scopesigma-dev-", "scopesigma-dev-_test", "scopesigma-dev-Test", "scopesigma-dev-test\n", "scopesigma-dev-test'", "foreign"])(
    "refuses malformed project %j even with a matching comment", invalid => {
      expect(() => assertResilienceIsolationMarker(`scopesigma-resilience-drill:${invalid}:${nonce}`, invalid, nonce)).toThrow();
    });
  it.each(["", nonce.slice(1), nonce + "0", nonce.toUpperCase(), nonce + "\n", nonce.replace("0", "g"), "'".repeat(32)])(
    "refuses malformed nonce %j even with a matching comment", invalid => {
      expect(() => assertResilienceIsolationMarker(`scopesigma-resilience-drill:${project}:${invalid}`, project, invalid)).toThrow();
    });

  it.each([null, "wrong-database-marker", marker])("checks the fixture connection before constructing any writer (%j)", async comment => {
    vi.resetModules();
    vi.stubEnv("RESILIENCE_DRILL", project);
    vi.stubEnv("RESILIENCE_DRILL_NONCE", nonce);
    fixtureDb.query.mockResolvedValue({ rows: [{ comment }] });
    fixtureDb.end.mockResolvedValue(undefined);
    fixtureDb.writer.mockImplementation(() => { throw new Error("Stop at first writer construction"); });
    const output = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const oldExitCode = process.exitCode;
    try {
      await import("../../scripts/dev/resilience-drill-fixture");
      expect(fixtureDb.query).toHaveBeenCalledExactlyOnceWith(
        "select shobj_description(oid, 'pg_database') as comment from pg_database where datname = current_database()",
      );
      expect(fixtureDb.writer).toHaveBeenCalledTimes(comment === marker ? 1 : 0);
      expect(fixtureDb.end).toHaveBeenCalledOnce();
      expect(output).toHaveBeenCalledExactlyOnceWith("Synthetic resilience fixture failed.");
      expect(process.exitCode).toBe(1);
    } finally { process.exitCode = oldExitCode; }
  });
});

function pythonProof(body: string): void {
  const proof = spawnSync("python3", ["-c", `
import importlib.util
import json
import re
from pathlib import Path
from unittest.mock import patch
spec=importlib.util.spec_from_file_location('drill','scripts/dev/resilience-drill.py')
m=importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
m.PROJECT='scopesigma-dev-test'
m._PORT='3401'
m.BASE='http://127.0.0.1:3401'
postgres_env=['PGDATA=/var/lib/postgresql/data','POSTGRES_DB=scopesigma','POSTGRES_USER=scopesigma']
${body}
print('PASS')
`], { encoding: "utf8" });
  expect(proof.status, proof.stderr).toBe(0);
  expect(proof.stdout.trim()).toBe("PASS");
}

it("launcher accepts only full-match isolated project settings", () => {
  pythonProof(`
for project,accepted in [('scopesigma-dev-test_1',True),('scopesigma-dev-',False),('scopesigma-dev-_x',False),('scopesigma-dev-X',False),('scopesigma-dev-x.extra',False),('scopesigma-dev-x ',False),('foreign',False)]:
    env='# scopesigma-isolated-dev-env\\nCOMPOSE_PROJECT_NAME='+project+'\\nSCOPESIGMA_PORT=3401\\n'
    with patch.object(Path,'read_text',return_value=env):
        assert m.isolated_settings(Path('.'))==((project,'3401') if accepted else (None,None))
`);
});

it("every drill SQL path clears libpq redirects and pins the local socket, port and explicit database", () => {
  pythonProof(`
import shlex
from unittest.mock import MagicMock
commands=[]
def compose(*args,**kwargs):
    assert args[:3]==('ps','-a','-q')
    return args[3]+'-id'
def run(args,**kwargs):
    if args[:3]==['docker','exec','-i']:
        assert kwargs=={'input':'select 1;'}
        commands.append(args)
        return '1\\n'
    assert args[:2]==['docker','inspect']
    if '{{json .Config.Env}}' in args: return json.dumps(postgres_env)
    if '{{json .Mounts}}' in args: return json.dumps([{'Type':'volume','Name':m.PROJECT+'_scopesigma_postgres19_data'}])
    return m.PROJECT
process=MagicMock()
process.stdout.readline.return_value='123\\n'
with patch.object(m,'compose',compose),patch.object(m,'run',run),patch.object(m.subprocess,'Popen',return_value=process) as popen:
    assert m.sql('select 1;')=='1'
    assert m.sql('select 1;',database='scopesigma_test')=='1'
    assert m.sql('select 1;','recovery-postgres','scopesigma_restore_resilience_0123456789ab')=='1'
    assert m.hold('project_mutation_requests')==(process,123)
assert len(commands)==3
for args,(service,database) in zip(commands,[('postgres',''),('postgres','scopesigma_test'),('recovery-postgres','scopesigma_restore_resilience_0123456789ab')]):
    assert args[:6]==['docker','exec','-i',service+'-id','sh','-c']
    assert args[7:]==['--',database]
popen.assert_called_once()
holder=popen.call_args.args[0]
assert holder[:6]==['docker','exec','-i','postgres-id','sh','-c']
assert len(holder)==7
assert popen.call_args.kwargs==dict(stdin=m.subprocess.PIPE,stdout=m.subprocess.PIPE,stderr=m.subprocess.DEVNULL,text=True)
process.stdin.write.assert_called_once_with('begin; lock table project_mutation_requests in exclusive mode; select pg_backend_pid();\\n')
process.stdin.flush.assert_called_once()
for command,is_holder in [(args[6],False) for args in commands]+[(holder[6],True)]:
    tokens=shlex.split(command)
    before_sql=['exec','env']+[token for key in m.PG_REDIRECT for token in ('-u',key)]
    if is_holder: before_sql+=['PGAPPNAME=scopesigma-n9-holder']
    target='$POSTGRES_DB' if is_holder else '$'+'{1:-$POSTGRES_DB}'
    assert tokens==before_sql+['psql','-X','-v','ON_ERROR_STOP=1','-Atq','-h','/var/run/postgresql','-p','5432','-U','$POSTGRES_USER','-d',target], tokens
    assert command.endswith(' -U "$POSTGRES_USER" -d "'+target+'"')
`);
});

it("SQL refuses connection strings and malformed explicit database names before any container operation", () => {
  pythonProof(`
invalid=['host=other port=6543 dbname=x','postgres://other/x','postgresql://other/x','=',"dbname=''",'','HOST=other PORT=6543 DBNAME=x','POSTGRESQL://other/x','Uppercase',"'scopesigma'",'"scopesigma"','scopesigma\\n',' scopesigma','9db','a'*64,123]
for database in invalid:
    with patch.object(m,'compose') as compose,patch.object(m,'run') as run,patch.object(m.subprocess,'Popen') as popen:
        try: m.sql('select 1;',database=database); raise AssertionError('accepted invalid database')
        except SystemExit as error: assert str(error)=='refused: database must be a lowercase simple identifier'
        compose.assert_not_called(); run.assert_not_called(); popen.assert_not_called()
`);
});

it.each(["POSTGRES_DB", "POSTGRES_USER"])("refuses missing or unsafe container %s before SQL or lock acquisition", key => {
  pythonProof(`
key=${JSON.stringify(key)}
invalid=[None,'host=other port=6543 dbname=x','postgres://other/x','postgresql://other/x','=',"dbname=''",'','HOST=other PORT=6543 DBNAME=x','POSTGRESQL://other/x',"'scopesigma'",'"scopesigma"','scopesigma\\n',' scopesigma','9db','a'*64]
for service in ('postgres','recovery-postgres'):
    for value in invalid:
        env=[item for item in postgres_env if not item.startswith(key+'=')]
        if value is not None: env.append(key+'='+value)
        def compose(*args,**kwargs):
            assert args==('ps','-a','-q',service), 'exec before identifier refusal'
            return service+'-id'
        def run(args,**kwargs):
            assert args[:2]==['docker','inspect'], 'exec before identifier refusal'
            if '{{json .Config.Env}}' in args: return json.dumps(env)
            if '{{json .Mounts}}' in args: return json.dumps([{'Type':'volume','Name':m.PROJECT+'_scopesigma_postgres19_data'}])
            return m.PROJECT
        actions=[lambda:m.sql('select 1;',service,'scopesigma_restore_resilience_0123456789ab')]
        if service=='postgres': actions.append(lambda:m.hold('project_mutation_requests'))
        with patch.object(m,'compose',compose),patch.object(m,'run',run),patch.object(m.subprocess,'Popen') as popen:
            for action in actions:
                try: action(); raise AssertionError('accepted invalid container identifier')
                except SystemExit as error: assert str(error)=='refused: postgres container '+key+' must be a simple identifier'
            popen.assert_not_called()
`);
});

it("container identifiers accept letters, underscores and the 63-character boundary in both services", () => {
  pythonProof(`
for service in ('postgres','recovery-postgres'):
    for identifier in ['scopesigma_restore_resilience_0123456789ab','Mixed_Case_123','_','A'*63]:
        def run(args,**kwargs):
            assert args[:2]==['docker','inspect'] and args[-1]=='proven-id'
            if '{{json .Config.Env}}' in args: return json.dumps(['POSTGRES_DB='+identifier,'POSTGRES_USER='+identifier])
            if '{{json .Mounts}}' in args: return json.dumps([{'Type':'volume','Name':m.PROJECT+'_scopesigma_postgres19_data'}])
            return m.PROJECT
        with patch.object(m,'compose',return_value='proven-id') as compose,patch.object(m,'run',run):
            assert m.label_guard(service)=='proven-id'
            compose.assert_called_once_with('ps','-a','-q',service)
`);
});

it.each(["postgres", "recovery-postgres", "holder"])("executes %s SQL on the inspected ID without a second service lookup", mode => {
  pythonProof(`
from unittest.mock import MagicMock
mode=${JSON.stringify(mode)}
service='postgres' if mode=='holder' else mode
lookups=[]; inspections=[]; executed=[]
def compose(*args,**kwargs):
    assert args==('ps','-a','-q',service)
    lookups.append(args)
    return 'proven-id' if len(lookups)==1 else 'replacement-id'
def run(args,**kwargs):
    if args[:3]==['docker','exec','-i']:
        executed.append(args[3]); assert kwargs=={'input':'select 1;'}
        return '1'
    assert args[:2]==['docker','inspect'] and args[-1]=='proven-id'
    inspections.append(args[3])
    if '{{json .Config.Env}}' in args: return json.dumps(postgres_env)
    if '{{json .Mounts}}' in args: return json.dumps([{'Type':'volume','Name':m.PROJECT+'_scopesigma_postgres19_data'}])
    return m.PROJECT
process=MagicMock(); process.stdout.readline.return_value='123\\n'
def popen(args,**kwargs):
    assert args[:3]==['docker','exec','-i']
    executed.append(args[3])
    return process
with patch.object(m,'compose',compose),patch.object(m,'run',run),patch.object(m.subprocess,'Popen',popen):
    if mode=='holder': assert m.hold('project_mutation_requests')==(process,123)
    else: assert m.sql('select 1;',service,'scopesigma_restore_resilience_0123456789ab')=='1'
assert len(lookups)==1 and executed==['proven-id']
assert len(inspections)==3 and inspections.count('{{json .Config.Env}}')==1
`);
});

it.each(["write-error", "flush-error", "read-interrupt", "read-error", "empty-pid"])(
  "cleans the holder and propagates acquisition failure: %s", mode => {
    pythonProof(`
from unittest.mock import MagicMock
mode=${JSON.stringify(mode)}
for cleanup_error in (None,BrokenPipeError(),m.subprocess.TimeoutExpired('holder',10)):
    process=MagicMock(); process.poll.return_value=None
    failure=None
    if mode=='write-error':
        failure=BrokenPipeError(); process.stdin.write.side_effect=failure
    elif mode=='flush-error':
        failure=OSError(); process.stdin.flush.side_effect=failure
    elif mode in ('read-interrupt','read-error'):
        failure=KeyboardInterrupt() if mode=='read-interrupt' else OSError()
        process.stdout.readline.side_effect=failure
    else: process.stdout.readline.return_value=''
    if cleanup_error is not None: process.communicate.side_effect=cleanup_error
    with patch.object(m,'label_guard',return_value='proven-id'),patch.object(m.subprocess,'Popen',return_value=process):
        try: m.hold('project_mutation_requests'); raise AssertionError('swallowed acquisition failure')
        except BaseException as error:
            if failure is not None: assert error is failure
            else: assert isinstance(error,ValueError)
    process.communicate.assert_called_once_with('rollback;\\n'+chr(92)+'q\\n',timeout=10)
    if cleanup_error is None: process.terminate.assert_not_called()
    else:
        process.terminate.assert_called_once(); process.wait.assert_called_once_with(timeout=10)
`);
  },
);

it("drill and load-test reject the same libpq redirect keys", () => {
  pythonProof(`
spec=importlib.util.spec_from_file_location('load_test','scripts/dev/load-test.py')
load_test=importlib.util.module_from_spec(spec); spec.loader.exec_module(load_test)
assert isinstance(m.PG_REDIRECT,tuple) and m.PG_REDIRECT==load_test.PG_REDIRECT
`);
});

it("drill source contains no psql invocation outside the shared command builder", () => {
  pythonProof(`
import ast
tree=ast.parse(Path('scripts/dev/resilience-drill.py').read_text())
builders=[node for node in tree.body if isinstance(node,ast.FunctionDef) and node.name=='psql_command']
assert len(builders)==1
builder=builders[0]
# Inspect string literals, including shell commands and argv elements; comments do not count.
invocations=[node for node in ast.walk(tree) if isinstance(node,ast.Constant) and isinstance(node.value,str) and re.search(r'\\bpsql\\b',node.value)]
assert len(invocations)==1
assert builder.lineno <= invocations[0].lineno <= builder.end_lineno
`);
});

it("launcher refuses every libpq redirect in either database container before any exec or lock holder", () => {
  pythonProof(`
for service in ('postgres','recovery-postgres'):
    for key in m.PG_REDIRECT:
        for value in ('unproved-database',''):
            def compose(*args,**kwargs):
                assert args==('ps','-a','-q',service), 'exec before redirect refusal'
                return service+'-id'
            def run(args,**kwargs):
                assert args[:2]==['docker','inspect'], 'exec before redirect refusal'
                if '{{json .Config.Env}}' in args: return json.dumps(postgres_env+[key+'='+value])
                if '{{json .Mounts}}' in args: return json.dumps([{'Type':'volume','Name':m.PROJECT+'_scopesigma_postgres19_data'}])
                return m.PROJECT
            actions=[lambda:m.sql('select 1;',service,'scopesigma_restore_test')]
            if service=='postgres': actions.append(lambda:m.hold('project_mutation_requests'))
            with patch.object(m,'compose',compose),patch.object(m,'run',run),patch.object(m.subprocess,'Popen') as popen:
                for action in actions:
                    try: action(); raise AssertionError('accepted libpq redirect '+key)
                    except SystemExit as error: assert str(error)=='refused: postgres container must not set libpq connection defaults'
                popen.assert_not_called()
`);
});

it("launcher marks the proven postgres database for each fixture and always clears it, including failures", () => {
  pythonProof(`
nonces=[]
for mode in ['success','fixture-failure','invalid-output','marker-failure']:
    calls=[]
    def compose(*args,**kwargs):
        if args==('ps','-a','-q','app'): return 'app-id'
        if args==('ps','-a','-q','postgres'): return 'postgres-id'
        assert args[:3]==('exec','-T','-e') and args[-1]=='scripts/dev/resilience-drill-fixture.ts'
        assert args[3]=='RESILIENCE_DRILL='+m.PROJECT and args[4]=='-e'
        assert args[5]=='RESILIENCE_DRILL_NONCE='+nonces[-1]
        assert args[6]=='app' and calls[-1]=='set'
        calls.append('fixture')
        if mode=='fixture-failure': raise RuntimeError('fixture failed')
        return 'invalid' if mode=='invalid-output' else '{"actorKey":"synthetic"}'
    def run(args,**kwargs):
        if args[:3]==['docker','exec','-i']:
            assert args[3:6]==['postgres-id','sh','-c'] and args[7:]==['--','']
            assert '$POSTGRES_DB' in args[6] and '$POSTGRES_USER' in args[6]
            query=kwargs['input']
            assert 'current_database()' in query and query.endswith(' \\gexec\\n')
            if 'is null' in query:
                calls.append('clear')
                return ''
            assert calls[-1]=='postgres-volumes'
            match=re.search(r'scopesigma-resilience-drill:scopesigma-dev-test:([0-9a-f]{32})',query)
            assert match
            nonces.append(match[1]); calls.append('set')
            if mode=='marker-failure': raise RuntimeError('marker failed')
            return ''
        assert args[:2]==['docker','inspect']
        if '{{json .Config.Env}}' in args: return json.dumps(postgres_env)
        if '{{json .Mounts}}' in args:
            assert args[-1]=='postgres-id'
            calls.append('postgres-volumes')
            return json.dumps([{'Type':'volume','Name':m.PROJECT+'_scopesigma_postgres19_data'}])
        calls.append(args[-1]+'-label')
        return m.PROJECT
    with patch.object(m,'compose',compose),patch.object(m,'run',run):
        try:
            assert m.fixture()=={'actorKey':'synthetic'}
            assert mode=='success'
        except (RuntimeError,StopIteration): assert mode!='success'
    assert calls[0]=='app-id-label' and calls[-1]=='clear'
    assert calls.count('set')==1 and calls.count('clear')==1
    assert calls.count('fixture')==(0 if mode=='marker-failure' else 1)
assert len(set(nonces))==len(nonces)
`);
});

it("launcher refuses a foreign postgres label or volume before setting a marker or invoking the fixture", () => {
  pythonProof(`
for label,volume in [('foreign','scopesigma-dev-test_pg'),(m.PROJECT,'foreign_pg')]:
    def compose(*args,**kwargs):
        assert args[:3]==('ps','-a','-q')
        return args[3]+'-id'
    def run(args,**kwargs):
        assert args[:2]==['docker','inspect'], 'exec before label/volume refusal'
        if '{{json .Config.Env}}' in args: return json.dumps(postgres_env)
        if '{{json .Mounts}}' in args: return json.dumps([{'Type':'volume','Name':volume}])
        return m.PROJECT if args[-1]=='app-id' else label
    with patch.object(m,'compose',compose),patch.object(m,'run',run):
        try: m.fixture(); raise AssertionError('accepted foreign database')
        except SystemExit: pass
`);
});

it("launcher proves the running app label and exact loopback publication before any HTTP request", () => {
  pythonProof(`
for label,port in [('foreign','127.0.0.1:3401'),(m.PROJECT,'127.0.0.1:3000'),(m.PROJECT,'127.0.0.1:3402'),(m.PROJECT,'0.0.0.0:3401'),(m.PROJECT,'127.0.0.1:3401\\n[::1]:3401'),(m.PROJECT,'')]:
    def compose(*args,**kwargs):
        if args==('ps','-a','-q','app'): return 'app-id'
        assert args==('port','app','3000')
        return port
    with patch.object(m,'compose',compose),patch.object(m,'run',return_value=label),patch.object(m.urllib.request,'urlopen') as http,patch.object(m,'fixture') as fixture:
        for action in [m.healthy,lambda:m.scenario('editing','postgres')]:
            try: action(); raise AssertionError('accepted foreign HTTP target')
            except SystemExit: pass
        http.assert_not_called(); fixture.assert_not_called()
calls=[]
def compose(*args,**kwargs):
    calls.append(args)
    if args==('ps','-a','-q','app'): return 'app-id'
    assert args==('port','app','3000')
    return '127.0.0.1:3401\\n'
def request(*args,**kwargs):
    assert calls[-1]==('port','app','3000')
    return 200,{}
with patch.object(m,'compose',compose),patch.object(m,'run',return_value=m.PROJECT),patch.object(m,'request',request): m.healthy()
`);
});

it("resilience disruption refuses foreign/multiple containers and checks each label immediately before kill", () => {
  const proof = spawnSync("python3", ["-c", `
import importlib.util
from unittest.mock import patch
spec=importlib.util.spec_from_file_location('drill','scripts/dev/resilience-drill.py')
m=importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
m.PROJECT='scopesigma-dev-test'
for ids,label,accepted in [('one\\n','foreign',False),('one\\ntwo\\n',m.PROJECT,False),('',m.PROJECT,False),('one\\n',m.PROJECT,True)]:
    calls=[]
    def compose(*args,**kwargs):
        calls.append(('compose',args))
        if args==('ps','-a','-q','app'): return ids
        assert args==('kill','app')
        return ''
    def run(args,**kwargs):
        calls.append(('inspect',args))
        assert args[-1]=='one' and args[:2]==['docker','inspect']
        return label+'\\n'
    with patch.object(m,'compose',compose), patch.object(m,'run',run):
        try: m.disrupt('app','kill'); result=True
        except SystemExit: result=False
    assert result==accepted
    if accepted:
        assert [call[0] for call in calls]==['compose','inspect','compose']
    else:
        assert not any(call==('compose',('kill','app')) for call in calls)
for mounts,accepted in [('[{"Type":"bind","Source":"/srv/live"}]',False),('[{"Type":"volume","Name":"other_pg"}]',False),('[{"Type":"volume","Name":"scopesigma-dev-test_pg"}]',True)]:
    def compose(*args,**kwargs):
        return 'one\\n' if args==('ps','-a','-q','postgres') else ''
    def run(args,**kwargs):
        if '{{json .Config.Env}}' in args: return '["POSTGRES_DB=scopesigma","POSTGRES_USER=scopesigma"]'
        return mounts if '{{json .Mounts}}' in args else m.PROJECT+'\\n'
    with patch.object(m,'compose',compose), patch.object(m,'run',run):
        try: m.label_guard('postgres'); result=True
        except SystemExit: result=False
    assert result==accepted, mounts
print('PASS')
`], { encoding: "utf8" });
  expect(proof.status, proof.stderr).toBe(0);
  expect(proof.stdout.trim()).toBe("PASS");
});

it("launcher routes SIGTERM/SIGHUP through finally cleanup (marker clear) instead of dying silently", () => {
  pythonProof(`
import os, signal
src=Path('scripts/dev/resilience-drill.py').read_text()
main_block=src[src.index('if __name__ == "__main__":'):]
assert 'signal.SIGTERM' in main_block and 'signal.SIGHUP' in main_block and 'interrupt_on_signal' in main_block
for handled in (signal.SIGTERM, signal.SIGHUP):
    previous=signal.signal(handled, m.interrupt_on_signal)
    cleaned=[]
    try:
        try:
            os.kill(os.getpid(), handled)
            raise AssertionError('signal not delivered')
        finally:
            cleaned.append(True)
    except KeyboardInterrupt:
        pass
    finally:
        signal.signal(handled, previous)
    assert cleaned==[True]
`);
});
