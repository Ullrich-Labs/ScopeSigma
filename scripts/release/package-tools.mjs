// Bundle only the supported operator entry points, leaving no repository TS or
// development records in the flattened release tooling images.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { assertProductionImports, productionPackageDirectories, releaseToolKeep } from './package-tools-policy.mjs';
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile, readdir, rm } from 'node:fs/promises';
const require = createRequire(import.meta.url);
const tsxRequire = createRequire(require.resolve('tsx/package.json'));
const { build } = tsxRequire('esbuild');
const commands = {
  'db:verify-roles': 'ops/db-verify-roles', 'db:migrate': 'ops/db-migrate', 'db:backup': 'ops/db-backup', 'db:restore': 'ops/db-restore',
  'scope:demo': 'demo/scope-demo', 'admin:password': 'ops/admin-password',
};
await mkdir('/app/release-tools', { recursive: true });
const result = await build({ entryPoints: Object.fromEntries(Object.values(commands).map(name => [name.split('/').at(-1), `scripts/${name}.ts`])),
  outdir: '/app/release-tools', bundle: true, packages: 'external', platform: 'node',
  format: 'esm', target: 'node24', sourcemap: false, tsconfig: 'tsconfig.json', metafile: true,
});
for (const input of Object.keys(result.metafile.inputs)) {
  if (/(^|\/)(fixtures|reports|input|tests)(\/|$)|\.(test|spec)\./.test(input)) {
    throw new Error(`Forbidden release tooling input: ${input}`);
  }
}
const pkg = JSON.parse(await readFile('package.json', 'utf8'));
assertProductionImports(result.metafile, pkg.dependencies);
// pnpm prune needs store tarballs even for already-installed packages. Enumerate
// the installed production closure instead: no network, store mount or re-install.
const graph = JSON.parse(execFileSync('pnpm', ['list', '--prod', '--depth', 'Infinity', '--json'], { encoding: 'utf8' }));
const productionDirectories = productionPackageDirectories(graph);
if (!productionDirectories.size) throw new Error('Empty release production dependency closure');
for (const entry of await readdir('node_modules/.pnpm', { withFileTypes: true })) {
  if (entry.isDirectory() && entry.name !== 'node_modules' && !productionDirectories.has(entry.name)) {
    await rm(`node_modules/.pnpm/${entry.name}`, { recursive: true, force: true });
  }
}
for (const name of Object.keys(pkg.devDependencies ?? {})) {
  if (!Object.hasOwn(pkg.dependencies, name)) await rm(`node_modules/${name}`, { recursive: true, force: true });
}
await rm('node_modules/.bin', { recursive: true, force: true });
// Drop hoisted/optional-peer links whose development-only targets were removed.
async function removeDanglingLinks(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = `${directory}/${entry.name}`;
    if (entry.isSymbolicLink() && !existsSync(path)) await rm(path);
    else if (entry.isDirectory()) await removeDanglingLinks(path);
  }
}
await removeDanglingLinks('node_modules');
delete pkg.devDependencies;
pkg.scripts = Object.fromEntries(Object.entries(commands).map(([key, name]) => [key, `node release-tools/${name.split('/').at(-1)}.js`]));
await writeFile('package.json', JSON.stringify(pkg, null, 2) + '\n');
// pnpm 11 verifies dependencies before run and otherwise tries a network install
// after the package scripts are rewritten. Installed images are immutable/offline.
await writeFile('pnpm-workspace.yaml', 'verifyDepsBeforeRun: false\n');
for (const entry of await readdir('/app')) {
  if (!releaseToolKeep.has(entry)) await rm(`/app/${entry}`, { recursive: true, force: true });
}
// SQL and its journal are runtime inputs; Drizzle's source schema snapshots are not.
for (const entry of await readdir('/app/drizzle/meta')) {
  if (entry !== '_journal.json') await rm(`/app/drizzle/meta/${entry}`, { force: true });
}
