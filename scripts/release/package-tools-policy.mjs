import { isBuiltin } from 'node:module';

export const releaseToolKeep = new Set([
  'node_modules', 'release-tools', '.recovery-worker', 'drizzle', 'package.json', 'pnpm-workspace.yaml',
  'LICENSE', 'LICENSING.md', 'THIRD_PARTY_NOTICES.md',
]);

// esbuild reports package subpaths, while dependencies names the package root.
export function assertProductionImports(metafile, dependencies) {
  for (const output of Object.values(metafile.outputs)) {
    for (const entry of output.imports) {
      if (!entry.external || isBuiltin(entry.path)) continue;
      const name = entry.path.split('/').slice(0, entry.path.startsWith('@') ? 2 : 1).join('/');
      if (!Object.hasOwn(dependencies, name)) {
        throw new Error(`Release tooling external import is not a production dependency: ${entry.path}`);
      }
    }
  }
}

// pnpm list reads the installed lockfile without fetching registry/store data.
export function productionPackageDirectories(graph) {
  const directories = new Set();
  function visit(dependency) {
    const marker = '/node_modules/.pnpm/';
    if (dependency.path?.includes(marker)) {
      directories.add(dependency.path.split(marker).at(-1).split('/')[0]);
    }
    for (const group of [dependency.dependencies, dependency.optionalDependencies]) {
      for (const child of Object.values(group ?? {})) visit(child);
    }
  }
  for (const project of graph) visit(project);
  return directories;
}
