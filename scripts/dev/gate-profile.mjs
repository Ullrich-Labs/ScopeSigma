import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { workerKinds } from "./gate-resources.mjs";

export function profilePath(env = process.env) {
  const file = env.SCOPESIGMA_GATE_PROFILE ?? join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "scopesigma", "gate-profile.json");
  if (!isAbsolute(file)) throw new Error("The gate profile requires an absolute path outside the worktree.");
  return resolve(file);
}

function ensureOutside(file, root) {
  const outside = path => {
    const fromRoot = relative(root, path);
    if (!fromRoot.startsWith(`..${sep}`) && fromRoot !== ".." && !isAbsolute(fromRoot)) throw new Error("The gate profile must be outside the worktree.");
  };
  outside(file);
  // Check the resolved nearest existing parent before creating anything.
  for (let parent = dirname(file); ; parent = dirname(parent)) {
    try { outside(realpathSync(parent)); break; }
    catch (error) { if (error.code !== "ENOENT") throw error; }
  }
}

export function validateProfile(profile) {
  if (!profile || typeof profile !== "object" || Array.isArray(profile) || profile.schema !== 1 ||
      Object.keys(profile).some(key => !["schema", "hostRole", "reserveMiB", "workerMiB", "caps", "overrides", "suggestion"].includes(key))) {
    throw new Error("Invalid gate profile schema.");
  }
  if (profile.hostRole !== undefined && (typeof profile.hostRole !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(profile.hostRole))) {
    throw new Error("Invalid gate profile hostRole.");
  }
  for (const section of ["workerMiB", "caps", "overrides", "suggestion"]) {
    if (!Object.hasOwn(profile, section)) continue;
    const value = profile[section];
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Invalid gate profile ${section}.`);
    if (section === "suggestion" &&
        (!["change", "full"].includes(value.tier) || Object.keys(value).length !== 2 ||
        !value.workers || Object.keys(value.workers).length !== workerKinds.length)) throw new Error("Invalid gate profile suggestion.");
    const counts = section === "suggestion" ? value.workers : value;
    if (Object.entries(counts).some(([key, count]) => !workerKinds.includes(key) || !Number.isSafeInteger(count) || count < 1)) {
      throw new Error(`Invalid gate profile ${section} worker values.`);
    }
  }
  if (profile.reserveMiB !== undefined && (!Number.isSafeInteger(profile.reserveMiB) || profile.reserveMiB < 0)) throw new Error("Invalid gate profile reserveMiB.");
  return profile;
}

export function readProfile(file, root) {
  ensureOutside(file, root);
  try {
    if (!lstatSync(file).isFile()) throw new Error("The gate profile must be a regular file.");
    return validateProfile(JSON.parse(readFileSync(file, "utf8")));
  } catch (error) {
    if (error.code === "ENOENT") return { schema: 1 };
    throw error;
  }
}

export function writeProfile(file, root, update) {
  const profile = validateProfile(update(readProfile(file, root)));
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const staging = file + "." + randomUUID();
  try {
    writeFileSync(staging, JSON.stringify(profile, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    renameSync(staging, file);
  } finally { rmSync(staging, { force: true }); }
}

export function measureProfile(evidence, file, root) {
  const gate = JSON.parse(readFileSync(join(evidence, "gate-run.json"), "utf8"));
  if (gate.result !== "PASS" || !gate.resources?.measuring) throw new Error("Calibration requires a passed worker measurement gate.");
  const workerMiB = Object.fromEntries(workerKinds.map(kind => {
    const samples = gate.resources.measurements.filter(row => row.kind === kind);
    const measured = Math.max(...samples.map(row => row.peakBytes === null || row.startBytes === null ? 0 : row.peakBytes - row.startBytes));
    if (!Number.isFinite(measured) || measured <= 0) throw new Error(`No usable memory sample for ${kind} workers.`);
    // Round up and allow a 25% margin over sampled incremental cgroup memory.
    return [kind, Math.ceil(measured * 1.25 / (64 * 1024 ** 2)) * 64];
  }));
  writeProfile(file, root, profile => ({ ...profile, workerMiB }));
  return workerMiB;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [command, evidence] = process.argv.slice(2);
    if (command !== "measure" || !evidence || process.argv.length !== 4) throw new Error("Usage: node scripts/dev/gate-profile.mjs measure <gate-evidence>");
    console.log("Measured worker budgets (MiB):", measureProfile(evidence, profilePath(), realpathSync(process.cwd())));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
