import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { expect, it } from "vitest";

const require = createRequire(import.meta.url);
// Use the installed dev-tool dependencies, as the third-party notices generator does for YAML.
const requireFromEslint = createRequire(require.resolve("eslint/package.json"));
const { load } = requireFromEslint("js-yaml") as {
  load: (source: string) => unknown;
};
const { satisfies, valid } = requireFromEslint("semver") as {
  satisfies: (version: string, range: string) => boolean;
  valid: (version: string) => string | null;
};

type DependencyFields<T> = {
  dependencies?: Record<string, T>;
  optionalDependencies?: Record<string, T>;
};
type Manifest = DependencyFields<string> & {
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  name: string;
  version: string;
};
type Lockfile = {
  packages: Record<string, unknown>;
  snapshots: Record<string, DependencyFields<string>>;
  importers: Record<string, DependencyFields<{ version: string }> & {
    devDependencies?: Record<string, { version: string }>;
  }>;
};

const root = new URL("../../", import.meta.url);
const virtualStore = new URL("node_modules/.pnpm/", root);
const withoutPeers = (reference: string) => reference.split("(", 1)[0]!;

function readInstalledManifests(id: string): Manifest[] {
  const name = id.slice(0, id.lastIndexOf("@"));
  // Peer-qualified pnpm directories can have a suffix after the package ID.
  const prefix = id.replace("/", "+");
  return readdirSync(virtualStore).filter(entry => entry.startsWith(prefix)).flatMap(entry => {
    const file = new URL(`${entry}/node_modules/${name}/package.json`, virtualStore);
    if (!existsSync(file)) return [];
    const manifest = JSON.parse(readFileSync(file, "utf8")) as Manifest;
    return `${manifest.name}@${manifest.version}` === id ? [manifest] : [];
  });
}

function assertCurrentOverrides(
  overrides: Record<string, string>,
  lockfile: Lockfile,
  rootManifest: Manifest,
  installedManifests: (id: string) => Manifest[],
) {
  const snapshots = Object.entries(lockfile.snapshots);
  const stale = Object.entries(overrides).filter(([selector, replacement]) => {
    // Require one exact selector with at most one unversioned child.
    const [, name, version, child] = /^((?:@[\w.-]+\/)?[\w.-]+)@([^\s@>]+)(?:>((?:@[\w.-]+\/)?[\w.-]+))?$/.exec(selector) ?? [];
    if (!name || !version || !valid(version)) {
      throw new Error(`unsupported override selector: ${selector}`);
    }

    const resolvesToReplacement = (target: string, reference: string | undefined) => {
      if (!reference) return false;
      const resolvedVersion = withoutPeers(reference);
      return Object.hasOwn(lockfile.packages, `${target}@${resolvedVersion}`) && satisfies(resolvedVersion, replacement);
    };

    if (child) {
      const parentOrTarget = `${name}@${version}`;
      return !Object.hasOwn(lockfile.packages, parentOrTarget) || !snapshots.some(([id, deps]) =>
        withoutPeers(id) === parentOrTarget &&
        resolvesToReplacement(child, deps.optionalDependencies?.[child] ?? deps.dependencies?.[child]));
    }

    // An unscoped override such as qs@6.15.1 replaces that version in the lock.
    // Check the original request as well, since an unrelated edge can use the same replacement.
    const matchesRequest = (request: string | undefined) => request !== undefined && satisfies(version, request);
    const dependencyRequest = (manifest: Manifest) =>
      manifest.optionalDependencies?.[name] ?? manifest.dependencies?.[name] ?? manifest.peerDependencies?.[name];
    const importer = lockfile.importers["."];
    const direct = importer?.optionalDependencies?.[name] ?? importer?.dependencies?.[name] ?? importer?.devDependencies?.[name];
    if (resolvesToReplacement(name, direct?.version) &&
        matchesRequest(dependencyRequest(rootManifest) ?? rootManifest.devDependencies?.[name])) return false;
    return !snapshots.some(([id, deps]) =>
      resolvesToReplacement(name, deps.optionalDependencies?.[name] ?? deps.dependencies?.[name]) &&
      installedManifests(withoutPeers(id)).some(manifest => matchesRequest(dependencyRequest(manifest))));
  }).map(([selector]) => selector);

  if (stale.length) throw new Error(`Stale pnpm overrides with no matching dependency in pnpm-lock.yaml: ${stale.join(", ")}`);
}

it("exact workspace overrides match dependencies in the lockfile", () => {
  const { overrides = {} } = load(readFileSync(new URL("pnpm-workspace.yaml", root), "utf8")) as {
    overrides?: Record<string, string>;
  };
  const lockfile = load(readFileSync(new URL("pnpm-lock.yaml", root), "utf8")) as Lockfile;
  const manifest = JSON.parse(readFileSync(new URL("package.json", root), "utf8")) as Manifest;
  assertCurrentOverrides(overrides, lockfile, manifest, readInstalledManifests);
});

it("names a stale selector after its parent is bumped", () => {
  const selector = "@example/parent@1.0.0>child";
  const overrides = { [selector]: "2.0.0" };
  const manifest = { name: "workspace", version: "1.0.0" };
  const lockfile = (parentVersion: string): Lockfile => ({
    packages: { [`@example/parent@${parentVersion}`]: {}, "child@2.0.0": {} },
    snapshots: { [`@example/parent@${parentVersion}(peer@3.0.0)`]: { dependencies: { child: "2.0.0" } } },
    importers: {},
  });

  expect(() => assertCurrentOverrides(overrides, lockfile("1.0.0"), manifest, () => [])).not.toThrow();
  expect(() => assertCurrentOverrides(overrides, lockfile("1.0.1"), manifest, () => []))
    .toThrow(`Stale pnpm overrides with no matching dependency in pnpm-lock.yaml: ${selector}`);
});

it("requires a matching original request for an unscoped override", () => {
  const overrides = { "child@1.0.0": "2.0.0" };
  const parent = { name: "parent", version: "3.0.0" };
  const manifest = { name: "workspace", version: "1.0.0" };
  const lockfile: Lockfile = {
    packages: { "parent@3.0.0": {}, "child@2.0.0": {} },
    snapshots: { "parent@3.0.0": { dependencies: { child: "2.0.0" } } },
    importers: {},
  };

  expect(() => assertCurrentOverrides(overrides, lockfile, manifest, () => [{ ...parent, dependencies: { child: "1.0.0" } }]))
    .not.toThrow();
  expect(() => assertCurrentOverrides(overrides, lockfile, manifest, () => [{ ...parent, dependencies: { child: "^1.0.0" } }]))
    .not.toThrow();
  expect(() => assertCurrentOverrides(overrides, lockfile, manifest, () => [{ ...parent, dependencies: { child: "2.0.0" } }]))
    .toThrow("Stale pnpm overrides with no matching dependency in pnpm-lock.yaml: child@1.0.0");
});

it.each([
  "qs@^6.15.1",
  "p@^1.0.0>c",
  "p@1.0.0>c@2",
  "p@1.0.0>c>extra",
])("rejects unsupported override selector %s", selector => {
  const lockfile: Lockfile = {
    packages: { "p@1.0.0": {}, "c@2.0.0": {} },
    snapshots: { "p@1.0.0": { dependencies: { c: "2.0.0" } } },
    importers: {},
  };
  const manifest = { name: "workspace", version: "1.0.0" };

  expect(() => assertCurrentOverrides({ [selector]: "2.0.0" }, lockfile, manifest, () => []))
    .toThrow(`unsupported override selector: ${selector}`);
});
