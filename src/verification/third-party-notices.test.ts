import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error JavaScript build tooling has no declaration file.
import { renderNotices, assertCurrent, lockClosure, resolveLicenceEvidence, validatePlatformExclusions } from "../../scripts/dev/third-party-notices.mjs";
// @ts-expect-error JavaScript build tooling has no declaration file.
import { generateNotices } from "../../scripts/dev/generate-third-party-notices.mjs";
import { platformCasesUnavailable } from "../../config/test-platform-selection";

const platformCasesSkipped = platformCasesUnavailable("src/verification/third-party-notices.test.ts", "installed production closure");

const fixture = { packages: [{ name: "example", version: "1.0.0", license: "MIT", files: [{ name: "LICENSE", text: "MIT fixture" }] }], notInstalled: [], compiled: [], sourceOffer: "" };
describe("third-party notices", () => {
  it("rejects missing licence evidence", () => {
    expect(() => renderNotices({ ...fixture, packages: [{ ...fixture.packages[0], files: [] }] })).toThrow(/Missing licence evidence/);
  });
  it("rejects a stale fallback after a package version changes", () => {
    expect(() => resolveLicenceEvidence([{ name: "example", version: "2.0.0", files: [] }], {
      "example@1.0.0": { text: "MIT fixture", source: "https://example.org/v1/LICENSE" },
    })).toThrow(/Stale fallback/);
  });
  it("renders fallback text with pinned provenance", () => {
    const packages = resolveLicenceEvidence([{ ...fixture.packages[0], files: [] }], {
      "example@1.0.0": { text: "MIT upstream text", source: "https://example.org/v1/LICENSE" },
    });
    const output = renderNotices({ ...fixture, packages });
    expect(output).toContain("MIT upstream text");
    expect(output).toContain("Licence text from https://example.org/v1/LICENSE (package ships no licence file)");
  });
  it("rejects absent compatible packages and accepts only excluded target platforms", () => {
    const missing = [{ name: "binary", version: "1.0.0" }];
    for (const metadata of [{}, { os: ["linux"], cpu: ["x64"], libc: ["glibc"] }]) {
      expect(() => validatePlatformExclusions(missing, { packages: { "binary@1.0.0": metadata } })).toThrow(/Missing target-compatible/);
    }
    for (const metadata of [{ os: ["darwin"] }, { cpu: ["arm64"] }, { libc: ["musl"] }, { os: ["!linux"] }]) {
      expect(() => validatePlatformExclusions(missing, { packages: { "binary@1.0.0": metadata } })).not.toThrow();
    }
    expect(() => validatePlatformExclusions(missing, { packages: {} })).toThrow(/Missing lockfile metadata/);
  });
  it("is byte-identical across runs and rejects an added dependency without regeneration", () => {
    const committed = renderNotices(fixture);
    expect(renderNotices(fixture)).toBe(committed);
    expect(() => assertCurrent(committed, renderNotices({ ...fixture, packages: [...fixture.packages, { name: "new-dependency", version: "2.0.0", license: "ISC", files: [{ name: "LICENSE", text: "MIT fixture" }] }] }))).toThrow(/stale/);
  });
  it("traverses only production roots, includes optional packages and detects fixture closure additions", () => {
    const lock = { packages: { "example@1.0.0": { peerDependenciesMeta: { dev: { optional: true } } } }, importers: { ".": { dependencies: { example: { version: "1.0.0" } }, devDependencies: { dev: { version: "1.0.0" } } } }, snapshots: {
      "example@1.0.0": { optionalDependencies: { binary: "1.0.0", dev: "1.0.0" } }, "binary@1.0.0": {}, "dev@1.0.0": {},
    } };
    expect(lockClosure(lock)).toEqual([{ name: "binary", version: "1.0.0" }, { name: "example", version: "1.0.0" }]);
    const before = renderNotices({ ...fixture, notInstalled: lockClosure(lock) });
    lock.importers["."].dependencies = { ...lock.importers["."].dependencies, ...{ dev: { version: "1.0.0" } } };
    expect(() => assertCurrent(before, renderNotices({ ...fixture, notInstalled: lockClosure(lock) }))).toThrow(/stale/);
  });
  it.skipIf(platformCasesSkipped)("matches the installed production closure and lockfile", () => {
    const generated = generateNotices();
    expect(generateNotices()).toBe(generated);
    assertCurrent(readFileSync("THIRD_PARTY_NOTICES.md", "utf8"), generated);
  });
  it("keeps the source-offer pins equal to Dockerfile and Compose pins", () => {
    const notices = readFileSync("THIRD_PARTY_NOTICES.md", "utf8").split("<!-- source-offer:start -->")[1]!.split("<!-- source-offer:end -->")[0]!;
    const pins = (s: string) => [...new Set(s.match(/(?:node|postgres):[\w.-]+@sha256:[a-f0-9]{64}/g))].sort();
    expect(pins(notices)).toEqual(pins(["Dockerfile", "compose.yaml", "compose.isolated.yaml", "scripts/build-release-bundle.sh"].map(p => readFileSync(p, "utf8")).join("\n")));
  });
});
