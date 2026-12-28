import { execFileSync } from "node:child_process";
import { mkdtempSync, copyFileSync, mkdirSync, appendFileSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
it("invalidates the dependency tag for every build input and keeps identical inputs stable", () => {
  const root = mkdtempSync(join(tmpdir(), "quality-cache-"));
  try {
    mkdirSync(join(root, "scripts"));
    copyFileSync("scripts/quality-cache.sh", join(root, "scripts/quality-cache.sh"));
    const inputs = ["Dockerfile", "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", ".dockerignore"];
    for (const file of inputs) copyFileSync(file, join(root, file));
    const key = () => execFileSync("bash", [join(root, "scripts/quality-cache.sh"), "--key"], { encoding: "utf8" });
    let previous = key();
    expect(key()).toBe(previous);
    for (const file of inputs) { appendFileSync(join(root, file), "\n# changed\n"); const next = key(); expect(next).not.toBe(previous); previous = next; }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
it("skips dependency builds for existing keyed tags and builds a new tag after an input changes", () => {
  const root = mkdtempSync(join(tmpdir(), "quality-cache-build-"));
  try {
    mkdirSync(join(root, "scripts")); mkdirSync(join(root, "bin")); mkdirSync(join(root, "tags"));
    copyFileSync("scripts/quality-cache.sh", join(root, "scripts/quality-cache.sh"));
    for (const file of ["Dockerfile", "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", ".dockerignore"]) copyFileSync(file, join(root, file));
    writeFileSync(join(root, "bin/docker"), `#!/bin/bash
if [[ "$1 $2" == 'image inspect' ]]; then test -f "$CACHE_STATE/\${3##*:}"; exit; fi
if [[ "$1" == build ]]; then
  while (( $# )); do if [[ "$1" == --tag ]]; then touch "$CACHE_STATE/\${2##*:}"; echo build >> "$CACHE_STATE/builds"; fi; shift; done
  exit 0
fi
[[ "$1 $2" == 'image ls' ]]
`, { mode: 0o755 });
    const build = () => execFileSync("bash", [join(root, "scripts/quality-cache.sh")], { encoding: "utf8", env: { ...process.env, PATH: `${root}/bin:${process.env.PATH}`, CACHE_STATE: join(root, "tags") } });
    const cold = build();
    expect(build()).toBe(cold);
    expect(readFileSync(join(root, "tags/builds"), "utf8")).toBe("build\n");
    appendFileSync(join(root, "pnpm-lock.yaml"), "\n# new lock\n");
    expect(build()).not.toBe(cold);
    expect(readFileSync(join(root, "tags/builds"), "utf8")).toBe("build\nbuild\n");
  } finally { rmSync(root, { recursive: true, force: true }); }
});
