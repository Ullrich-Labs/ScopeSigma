import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertCurrent, compare, lf, lockClosure, renderNotices, sorted, resolveLicenceEvidence, validatePlatformExclusions } from './third-party-notices.mjs';

const require = createRequire(import.meta.url);
// ESLint is an installed, declared development tool; its YAML parser is used only
// for generation/verification, never shipped in the production closure.
const { load } = createRequire(require.resolve('eslint/package.json'))('js-yaml');
const fallbackDirectory = fileURLToPath(new URL('./third-party-notices/fallback-licences/', import.meta.url));
const filename = 'THIRD_PARTY_NOTICES.md';
function licenceFiles(directory, prefix = '') {
  return readdirSync(directory, { withFileTypes: true }).sort((a, b) => compare(a.name, b.name)).flatMap(entry => {
    if (entry.name === 'node_modules') return [];
    const name = prefix + entry.name;
    if (entry.isDirectory()) return licenceFiles(path.join(directory, entry.name), `${name}/`);
    if (!entry.isFile() || !/^(licen[sc]e|copying|copyright|notice)(?:$|[._-])/i.test(entry.name)) return [];
    return [{ name, text: lf(readFileSync(path.join(directory, entry.name), 'utf8')) }];
  });
}
export function collectNotices() {
  if (process.platform !== 'linux' || process.arch !== 'x64') throw new Error('Generate notices on linux/amd64');
  const graph = JSON.parse(execFileSync('pnpm', ['list', '--prod', '--depth', 'Infinity', '--json'], { encoding: 'utf8' }));
  const packages = new Map();
  function visit(node) {
    for (const group of [node.dependencies, node.optionalDependencies]) {
      for (const dependency of Object.values(group ?? {})) {
        const manifestPath = path.join(dependency.path, 'package.json');
        // pnpm list also reports uninstalled optional platform packages.
        if (!existsSync(manifestPath)) continue;
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
        const key = `${manifest.name}@${manifest.version}`;
        if (!packages.has(key)) {
          packages.set(key, { name: manifest.name, version: manifest.version,
            license: typeof manifest.license === 'string' ? manifest.license : manifest.license?.type ?? 'UNDECLARED',
            repository: typeof manifest.repository === 'string' ? manifest.repository : manifest.repository?.url,
            homepage: manifest.homepage, files: licenceFiles(dependency.path) });
        }
        visit(dependency);
      }
    }
  }
  graph.forEach(visit);
  const lock = load(readFileSync('pnpm-lock.yaml', 'utf8'));
  const closure = lockClosure(lock);
  const notInstalled = closure.filter(p => !packages.has(`${p.name}@${p.version}`));
  validatePlatformExclusions(notInstalled, lock);
  const fallbacks = Object.fromEntries(Object.entries(JSON.parse(readFileSync(path.join(fallbackDirectory, 'index.json'), 'utf8'))).map(([key, value]) => [key, { ...value, text: readFileSync(path.join(fallbackDirectory, value.file), 'utf8') }]));
  const evidencedPackages = resolveLicenceEvidence(sorted(packages.values()), fallbacks);
  const sourceOffer = readFileSync(filename, 'utf8').match(/<!-- source-offer:start -->[\s\S]*?<!-- source-offer:end -->/)?.[0];
  if (!sourceOffer) throw new Error('Missing source-offer section in THIRD_PARTY_NOTICES.md');
  return { packages: evidencedPackages, notInstalled,
    compiled: licenceFiles('node_modules/next/dist/compiled').map(f => ({ ...f, name: f.name.slice(0, f.name.lastIndexOf('/')) || 'next' })), sourceOffer };
}
export function generateNotices() { return renderNotices(collectNotices()); }
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const output = generateNotices();
  if (process.argv.includes('--check')) assertCurrent(readFileSync(filename, 'utf8'), output);
  else writeFileSync(filename, output);
}
