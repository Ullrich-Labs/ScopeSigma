import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { baseImagePinProblems, COMPOSE_PATH, DOCKERFILE_PATH } from "./base-image-pins";

// Git supplies the tracked inventory on a checkout. The quality image excludes
// .git, so inspect its copied build context instead (a conservative superset).
function repositoryFiles(): string[] {
  if (existsSync(".git")) return execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean);
  const walk = (directory: string): string[] => readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    if (["node_modules", ".next", ".git", ".recovery-worker", ".server-hooks"].includes(entry.name)) return [];
    const path = directory === "." ? entry.name : `${directory}/${entry.name}`;
    return entry.isDirectory() ? walk(path) : [path];
  });
  return walk(".");
}

const digest = "a".repeat(64);
const check = (path: string, content: string) => baseImagePinProblems([{ path, content }]);

describe("base image pins", () => {
  it("pins every external image in the repository", () => {
    const files = repositoryFiles().filter(path => DOCKERFILE_PATH.test(path) || COMPOSE_PATH.test(path) || path.endsWith(".sh"));
    expect(files).toContain("Dockerfile");
    expect(files).toContain("scripts/build-release-bundle.sh");
    expect(baseImagePinProblems(files.map(path => ({ path, content: readFileSync(path, "utf8") })))).toEqual([]);
  });

  it.each([
    ["Dockerfile", "FROM node:24"],
    ["nested/Dockerfile.tools", "FROM --platform=linux/amd64 node:24 AS build"],
    ["compose.yaml", "    image: postgres:18"],
    ["scripts/example/compose.test.yaml", "    image: 'postgres:18'"],
    ["scripts/example.sh", "cat <<'DOCKERFILE'\nFROM node:24\nDOCKERFILE"],
    ["compose.yml", "    image: postgres:18"],
    ["docker-compose.yaml", "    image: postgres:18"],
    ["compose.yaml", '    "image": postgres:18'],
    ["compose.yaml", "    build:\n      dockerfile_inline: |\n        FROM postgres:18"],
    ["compose.yaml", "    image: ${POSTGRES_IMAGE:-postgres:18}"],
    ["scripts/release/compose.yaml", "    image: ${POSTGRES_IMAGE:-postgres:18}"],
    ["compose.yaml", "    image: '@RUNTIME_IMAGE@'"],
    ["Dockerfile", "ARG SOURCE_IMAGE=node:24\nFROM ${SOURCE_IMAGE}"],
    ["scripts/example.sh", `cat <<'A'\nFROM node:24@sha256:${digest} AS postgres\nA\ncat <<'B'\nFROM postgres\nB`],
  ])("rejects an unpinned reference in %s: %j", (path, content) => {
    expect(check(path, content)).toEqual([expect.stringMatching(/unpinned external image/)]);
  });

  it("accepts digest pins, including quoted Compose values, quoted keys and anchors", () => {
    expect(check("Dockerfile", `FROM node:24@sha256:${digest} AS base`)).toEqual([]);
    expect(check("compose.yaml", `image: 'postgres:18@sha256:${digest}' # comment`)).toEqual([]);
    expect(check("compose.yml", `"image": "postgres:18@sha256:${digest}"`)).toEqual([]);
    expect(check("compose.yaml", `image: &pg postgres:18@sha256:${digest}`)).toEqual([]);
    expect(check("compose.yaml", `dockerfile_inline: |\n  FROM postgres:18@sha256:${digest}`)).toEqual([]);
  });

  it.each(["short", "g".repeat(64), "a".repeat(65)])("rejects malformed digest %s", value => {
    expect(check("Dockerfile", `FROM node:24@sha256:${value}`)).toHaveLength(1);
  });

  it("allows only defined stage names, scratch, local images and the approved file-scoped templates", () => {
    expect(check("Dockerfile", `FROM node:24@sha256:${digest} AS base\nFROM base AS build\nFROM build\nFROM scratch`)).toEqual([]);
    expect(check("Dockerfile", "FROM future\nFROM scratch AS future")).toHaveLength(1);
    expect(check("scripts/release/Dockerfile.tools", "FROM ${SOURCE_IMAGE} AS packaged\nFROM scratch")).toEqual([]);
    expect(check("compose.yaml", "image: scopesigma-operations:local")).toEqual([]);
    expect(check("compose.isolated.yaml", "image: ${SCOPESIGMA_OPERATIONS_IMAGE:?}")).toEqual([]);
    expect(check("scripts/release/compose.yaml", "image: '@RUNTIME_IMAGE@'\nimage: '@POSTGRES_IMAGE@'")).toEqual([]);
    expect(check("scripts/demo/example.sh", "image: $project-runtime:local")).toEqual([]);
  });

  it("allows the named preflight fixture only in its fixture script", () => {
    const content = "image: 'scopesigma-release-runtime:fixture'";
    expect(check("tests/release/preflight.sh", content)).toEqual([]);
    expect(check("compose.yaml", content)).toHaveLength(1);
    expect(check("tests/release/preflight.sh", "image: postgres:18")).toHaveLength(1);
  });

  it("allows the smoke quality template only in its owning script", () => {
    expect(check("scripts/dev/hardened-release-smoke.sh", "image: {p}-quality")).toEqual([]);
    expect(check("scripts/other.sh", "image: {p}-quality")).toHaveLength(1);
    expect(check("scripts/dev/hardened-release-smoke.sh", "image: postgres:18")).toHaveLength(1);
  });

  it("allows only the disposable helper's exact local image templates", () => {
    const helper = "scripts/dev/disposable-site.sh";
    const localImages = ["$project-migration:latest", "$project-operations:dell", "$project-pilot:dell", "$project-app:latest"];
    const images = localImages.map(image => `image: ${image}`).join("\n");
    expect(check(helper, images)).toEqual([]);
    expect(check("scripts/other.sh", images)).toHaveLength(localImages.length);
    expect(check(helper, "image: $project-pilot:other")).toHaveLength(1);
  });

  it("ignores SQL and TypeScript FROM keywords", () => {
    expect(check("drizzle/schema.sql", "FROM projects")).toEqual([]);
    expect(check("src/example.ts", "FROM postgres:18")).toEqual([]);
  });

  it("keeps the literal Node tag, ARG and approved digest paired", () => {
    const dockerfile = readFileSync("Dockerfile", "utf8");
    const version = dockerfile.match(/^ARG NODE_VERSION=(\S+)$/m)?.[1];
    const reference = dockerfile.match(/^FROM (node:\S+) AS base$/m)?.[1];
    expect(version).toBeDefined();
    expect(reference).toBe(`node:${version}-bookworm-slim@sha256:01d566e8d94d8c619591d78652babfccd3c6992a3dffa9ed5ab39e11cf6c70e9`);
    // Update this approved pair only after resolving the new tag's index digest.
    expect(reference).toBe("node:24.22.2-bookworm-slim@sha256:01d566e8d94d8c619591d78652babfccd3c6992a3dffa9ed5ab39e11cf6c70e9");
    expect(dockerfile).toContain("NODE_VERSION=${NODE_VERSION}");
  });
});

it("allows a global argument defaulting to an already defined internal stage, never an external default", () => {
  const stage = `FROM node:24@sha256:${digest} AS quality-dependencies`;
  expect(check("Dockerfile", `ARG QUALITY_DEPENDENCIES=quality-dependencies\n${stage}\nFROM \${QUALITY_DEPENDENCIES} AS quality`)).toEqual([]);
  expect(check("Dockerfile", `ARG QUALITY_DEPENDENCIES=node:24\n${stage}\nFROM \${QUALITY_DEPENDENCIES} AS quality`)).toHaveLength(1);
  expect(check("Dockerfile", `${stage}\nARG QUALITY_DEPENDENCIES=quality-dependencies\nFROM \${QUALITY_DEPENDENCIES} AS quality`)).toHaveLength(1);
  expect(check("Dockerfile", `ARG QUALITY_DEPENDENCIES=future\nFROM \${QUALITY_DEPENDENCIES} AS quality\n${stage}`)).toHaveLength(1);
});
