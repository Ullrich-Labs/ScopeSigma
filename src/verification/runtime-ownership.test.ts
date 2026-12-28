import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const dockerfile = readFileSync("Dockerfile", "utf8");

type Instruction = { keyword: string; args: string };

function instructions(source: string): Instruction[] {
  return source
    // Dockerfile comments occupy their own lines; inline # is part of an argument.
    .replace(/^[ \t]*#.*(?:\r?\n|$)/gm, "")
    .replace(/\\\r?\n[ \t]*/g, " ")
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => {
      const match = /^([a-z]+)\s+(.+)$/i.exec(line);
      if (!match || !match[1] || match[2] === undefined) throw new Error(`Unsupported Dockerfile instruction: ${line}`);
      const keyword = match[1].toUpperCase();
      let args = match[2].replace(/[ \t]+/g, " ");
      if (["COPY", "ADD"].includes(keyword)) {
        args = args.replace(/--[a-z-]+(?==|\s|$)/gi, flag => flag.toLowerCase());
      }
      return { keyword, args };
    });
}

function stage(steps: Instruction[], name: string): Instruction[] {
  const start = steps.findIndex(step => step.keyword === "FROM" && new RegExp(`\\s+AS\\s+${name}$`, "i").test(step.args));
  if (start === -1) throw new Error(`Missing Dockerfile stage: ${name}`);
  const next = steps.findIndex((step, index) => index > start && step.keyword === "FROM");
  return steps.slice(start, next === -1 ? undefined : next);
}

/** Instructions that change the filesystem, in order. */
function filesystemSteps(block: Instruction[]): string[] {
  return block.filter(step => ["RUN", "COPY", "ADD"].includes(step.keyword))
    .map(step => `${step.keyword} ${step.args}`);
}

function checkRuntimeOwnership(source: string): void {
  const parsed = instructions(source);
  const aliases = new Set<string>();
  for (const step of parsed.filter(step => step.keyword === "FROM")) {
    const alias = /\s+AS\s+(\S+)$/i.exec(step.args)?.[1]?.toLowerCase();
    if (alias) {
      if (aliases.has(alias)) throw new Error(`Duplicate Dockerfile stage: ${alias}`);
      aliases.add(alias);
    }
  }
  const rootfs = stage(parsed, "runtime-rootfs"), runtime = stage(parsed, "runtime");
  for (const block of [rootfs, runtime]) {
    for (const step of block.filter(step => ["COPY", "ADD"].includes(step.keyword))) {
      expect(step.args).not.toMatch(/--chown(?:=|\s|$)/);
    }
  }
  // Normalization covers inherited /app directories and every copied artifact, so it must be
  // the last filesystem change of the rootfs; package maintenance belongs before it.
  const steps = filesystemSteps(rootfs);
  expect(steps.at(-1)).toMatch(/^RUN chown -R root:root \/app\s+&&\s+chmod -R u=rwX,go=rX \/app\s*$/);
  expect(steps.filter(step => /\/app\b/.test(step) && /^RUN\b/.test(step))).toHaveLength(1);
  const normalization = rootfs.findIndex(step => step.keyword === "RUN" && /\/app\b/.test(step.args));
  for (const step of rootfs.slice(normalization + 1).filter(step => ["USER", "WORKDIR"].includes(step.keyword))) {
    throw new Error(`rootfs ${step.keyword} after normalization: ${step.args}`);
  }
  // The runtime only flattens that rootfs: no later step can re-own or add application files.
  expect(runtime[0]?.args).toMatch(/^scratch\s+AS\s+runtime$/i);
  expect(filesystemSteps(runtime)).toEqual(["COPY --from=runtime-rootfs / /"]);
  // The last USER wins. Require this Dockerfile's exact named app user, without a group override.
  expect(runtime.filter(step => step.keyword === "USER").at(-1)?.args).toBe("node");
  expect(runtime.some(step => step.keyword === "VOLUME")).toBe(false);
  for (const step of runtime.filter(step => step.keyword === "WORKDIR" && step.args !== "/app")) {
    throw new Error(`runtime WORKDIR must be /app: ${step.args}`);
  }
}

it("ships a root-owned, non-writable application tree in the flattened runtime", () => {
  checkRuntimeOwnership(dockerfile);
});

it("accepts case-insensitive, indented instructions and flags with comments and continuations", () => {
  const formatted = dockerfile
    .replace(/^(FROM|RUN|COPY|ADD|USER)\b/gm, keyword => `   ${keyword.toLowerCase()}`)
    .replace(/\bAS\b/g, "as")
    .replace(/--(?:from|chown)=/g, flag => flag.toUpperCase())
    .replace("&& chmod -R", "# Comment inside a continued instruction\n    && chmod -R");
  expect(formatted).not.toBe(dockerfile);
  for (const rewritten of ["--FROM=", "# Comment inside a continued instruction"]) {
    expect(formatted).toContain(rewritten);
  }
  // Lowercase keyword and alias inside actual FROM instructions (a comment containing " as " does not count).
  expect(formatted).toMatch(/^ {3}from \S+ as runtime-rootfs$/m);
  expect(formatted).toMatch(/^ {3}from scratch as runtime$/m);
  checkRuntimeOwnership(formatted);
});

function appendToRootfs(instruction: string): string {
  return dockerfile.replace(/^FROM scratch AS runtime$/m, `${instruction}\n\nFROM scratch AS runtime`);
}

it("rejects a duplicate stage alias regardless of case", () => {
  const changed = `${dockerfile}\nFROM base AS RuNtImE\nUSER root\n`;
  expect(() => checkRuntimeOwnership(changed)).toThrow("Duplicate Dockerfile stage: runtime");
});

it.each(["workdir /app/x", "USER node"])(
  "rejects rootfs state changes after normalization: %s", instruction => {
    const changed = appendToRootfs(instruction);
    expect(changed).not.toBe(dockerfile);
    expect(() => checkRuntimeOwnership(changed)).toThrow(/^rootfs (?:USER|WORKDIR) after normalization: /);
  },
);

it("rejects a runtime WORKDIR that creates a directory after USER node", () => {
  const changed = `${dockerfile}\nWORKDIR /app/.next/cache\nWORKDIR /app\n`;
  expect(() => checkRuntimeOwnership(changed)).toThrow("runtime WORKDIR must be /app: /app/.next/cache");
});

it.each(["run chown -R node:node /app", "COPY /new-file /app/new-file"])(
  "rejects a rootfs filesystem change after normalization: %s", instruction => {
    expect(() => checkRuntimeOwnership(appendToRootfs(instruction))).toThrow();
  },
);

it("rejects a second rootfs RUN touching /app even before normalization", () => {
  const changed = dockerfile.replace("RUN chown -R root:root /app", "   run chmod 777 /app\nRUN chown -R root:root /app");
  expect(() => checkRuntimeOwnership(changed)).toThrow();
});

it.each(["COPY", "ADD"])("rejects rootfs %s ownership flags even before normalization", keyword => {
  const changed = dockerfile.replace("COPY --from=build /app/public /app/public", `   ${keyword.toLowerCase()} --CHOWN=node:node /app/public /app/public`);
  expect(() => checkRuntimeOwnership(changed)).toThrow();
});

it.each([
  "   user 0", "USER node:root",
  "   copy --chown=node:node /app /app",
  "   run chown -R node:node /app", "   volume /app",
])("rejects a runtime override: %s", instruction => {
  expect(() => checkRuntimeOwnership(`${dockerfile}\n${instruction}\n`)).toThrow();
});

it("rejects a runtime with no explicit USER", () => {
  expect(() => checkRuntimeOwnership(dockerfile.replace(/^USER node$/gm, ""))).toThrow();
});

it("uses the final runtime USER", () => {
  checkRuntimeOwnership(`${dockerfile}\nUSER root\nuser node\n`);
});

it.each([
  ["FROM scratch AS runtime", "   from base as runtime"],
  ["COPY --from=runtime-rootfs / /", "   copy --from=base / /"],
])("rejects changed runtime flattening: %s", (before, after) => {
  expect(() => checkRuntimeOwnership(dockerfile.replace(before, after))).toThrow();
});

it("ships the licence terms at /app/LICENSE and /app/LICENSING.md in the runtime image (#81)", () => {
  const rootfs = stage(instructions(dockerfile), "runtime-rootfs");
  // Copied from the build context (the release builder allowlists both files) before normalization.
  expect(filesystemSteps(rootfs)).toContain("COPY LICENSE LICENSING.md THIRD_PARTY_NOTICES.md /app/");
  expect(filesystemSteps(stage(instructions(dockerfile), "runtime"))).toEqual(["COPY --from=runtime-rootfs / /"]);
});
