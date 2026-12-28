import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect } from "vitest";
import { posixShellWord } from "../helpers/posix-shell-word";

/** Observe the committed restore before the application's post-restore revoke helper. */
export async function proveRestoreWindow<T>(action: () => Promise<T>): Promise<T> {
  const directory = await mkdtemp(path.join(tmpdir(), "scopesigma-restore-window-")), originalPath = process.env.PATH;
  const wrapper = path.join(directory, "pg_restore"), proof = path.join(directory, "proof");
  await writeFile(wrapper, `#!/bin/sh
export PATH=${posixShellWord(originalPath ?? "/usr/bin:/bin")}
case " $* " in *" --dbname "*) ;; *) exec pg_restore "$@";; esac
psql -X -At -v ON_ERROR_STOP=1 -c "select not exists(select 1 from pg_database d cross join lateral aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) a where d.datname=current_database() and a.grantee=0 and a.privilege_type in ('CONNECT','TEMPORARY'))" >> ${posixShellWord(proof)} || exit 8
pg_restore "$@" || exit $?
psql -X -At -v ON_ERROR_STOP=1 -c "select not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a where n.nspname='public' and a.grantee=0 and a.privilege_type='EXECUTE')" >> ${posixShellWord(proof)} || exit 8
`);
  await chmod(wrapper, 0o700); process.env.PATH = `${directory}:${originalPath ?? "/usr/bin:/bin"}`;
  try { const result = await action(); expect(await readFile(proof, "utf8")).toBe("t\nt\n"); return result; }
  finally { if (originalPath === undefined) delete process.env.PATH; else process.env.PATH = originalPath; await rm(directory, { recursive: true, force: true }); }
}
