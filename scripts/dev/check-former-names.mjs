import { hash } from "node:crypto";
import { lstatSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";

export const formerNamePolicyPath = "config/gate/former-names.json";
export const hasFormerNamePolicy = root => lstatSync(join(root, formerNamePolicyPath), { throwIfNoEntry: false }) !== undefined;
const sha256 = value => hash("sha256", value);
const isDigest = value => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);

function loadPolicy(root) {
  let policy;
  try {
    policy = JSON.parse(readFileSync(join(root, formerNamePolicyPath), "utf8"));
  } catch {
    throw new Error(`Cannot read policy in ${formerNamePolicyPath}`);
  }
  if (!policy || !Array.isArray(policy.denied) || !policy.denied.length ||
      !policy.denied.every(entry => entry && typeof entry.category === "string" && /^[a-zA-Z ]+$/.test(entry.category) &&
        typeof entry.prefix === "string" && /^[a-z0-9]{2}$/.test(entry.prefix) &&
        Number.isSafeInteger(entry.length) && entry.length > entry.prefix.length && isDigest(entry.sha256)) ||
      !Array.isArray(policy.allowedRecords) || !policy.allowedRecords.every(isDigest) ||
      !policy.existingLines || Array.isArray(policy.existingLines) || typeof policy.existingLines !== "object" ||
      !Object.entries(policy.existingLines).every(([path, lines]) =>
        isDigest(path) && Array.isArray(lines) && lines.length > 0 && lines.every(isDigest))) {
    throw new Error(`Invalid policy in ${formerNamePolicyPath}`);
  }
  return policy;
}

// A short prefix locates candidates. The fingerprint is the only exact identifier
// comparison, so the denied values themselves need not be committed or logged.
function* matches(value, denied) {
  const lower = value.replace(/[A-Z]/g, letter => letter.toLowerCase());
  for (const { prefix, length, sha256: expected, category } of denied) {
    for (let start = lower.indexOf(prefix); start !== -1; start = lower.indexOf(prefix, start + 1)) {
      if (sha256(lower.slice(start, start + length)) === expected) yield { start, length, category };
    }
  }
}

function scanFormerNames(root, paths) {
  const policy = loadPolicy(root);
  const { denied, allowedRecords, existingLines } = policy;
  const checkout = realpathSync(root);
  const findings = [];
  const recordPaths = new Set(allowedRecords);
  const unused = new Map(Object.entries(existingLines).map(([id, lines]) => [id, { label: `file SHA-256 ${id}`, lines, used: [] }]));
  for (const path of new Set(paths)) {
    const pathDigest = sha256(path);
    if (recordPaths.has(pathDigest) ||
        [...path.matchAll(/\//g)].some(({ index }) => recordPaths.has(sha256(path.slice(0, index + 1))))) continue;
    const pathMatches = [...matches(path, denied)];
    const label = pathMatches.length
      ? pathMatches.reduce((characters, { start, length }) => {
        characters.fill("*", start, start + length);
        return characters;
      }, path.split("")).join("")
      : path;
    const displayPath = /[\r\n\t]/.test(label) ? JSON.stringify(label) : label;
    const exception = unused.get(pathDigest);
    if (exception) exception.label = displayPath;
    for (const category of new Set(pathMatches.map(match => match.category))) {
      findings.push(`${displayPath}: ${category} in file name`);
    }

    const file = join(checkout, path);
    let contents;
    try {
      const stat = lstatSync(file, { throwIfNoEntry: false });
      if (!stat?.isFile() && !stat?.isSymbolicLink()) continue;
      const parent = relative(checkout, realpathSync(dirname(file)));
      if (isAbsolute(parent) || parent.split(sep)[0] === "..") {
        throw new Error("File is outside the checkout");
      }
      contents = stat.isSymbolicLink() ? readlinkSync(file) : readFileSync(file, "utf8");
    } catch {
      throw new Error(`Cannot scan repository file ${displayPath}`);
    }
    const contentMatches = [...matches(contents, denied)];
    if (!contentMatches.length) continue;

    const byLine = new Map();
    for (const { start, category } of contentMatches) {
      const offset = contents.lastIndexOf("\n", start - 1) + 1;
      if (!byLine.has(offset)) byLine.set(offset, new Set());
      byLine.get(offset).add(category);
    }
    const allowedLines = exception?.lines ?? [];
    let line = 1, offset = 0;
    for (const text of contents.split("\n")) {
      const categories = byLine.get(offset);
      if (categories) {
        const digest = sha256(text.replace(/\r$/, ""));
        const allowedAt = allowedLines.indexOf(digest);
        if (allowedAt === -1) findings.push(`${displayPath}:${line}: ${[...categories].join(", ")}`);
        else {
          allowedLines.splice(allowedAt, 1);
          exception.used.push(digest);
        }
      }
      line += 1;
      offset += text.length + 1;
    }
  }
  return { policy, findings, unused };
}

export function formerNameFindings(root, paths) {
  const { findings, unused } = scanFormerNames(root, paths);
  for (const { label, lines } of unused.values()) {
    if (lines.length) findings.push(`${label}: unused former-name line exception(s) in ${formerNamePolicyPath}: ${lines.join(", ")}`);
  }
  return findings;
}
