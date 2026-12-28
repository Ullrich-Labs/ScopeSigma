export interface ImageSource { path: string; content: string }

export const DOCKERFILE_PATH = /(^|\/)Dockerfile[^/]*$/;
export const COMPOSE_PATH = /(^|\/)(docker-)?compose[^/]*\.ya?ml$/;
const PINNED = /^[^@\s]+:[^@\s]+@sha256:[a-fA-F0-9]{64}$/;

/** Locally built or templated references, each allowed only in the one file that uses it. */
const APPROVED_LOCAL: ReadonlyArray<readonly [string, string]> = [
  ["scripts/release/Dockerfile.tools", "${SOURCE_IMAGE}"],
  ["compose.isolated.yaml", "${SCOPESIGMA_OPERATIONS_IMAGE:?}"],
  ["scripts/release/compose.yaml", "@POSTGRES_IMAGE@"],
  ["scripts/release/compose.yaml", "@MIGRATION_IMAGE@"],
  ["scripts/release/compose.yaml", "@RUNTIME_IMAGE@"],
  ["scripts/release/compose.yaml", "@OPERATIONS_IMAGE@"],
  // The demo validates the selected revision's PostgreSQL digest before rendering.
  ["scripts/demo/demo-instance.sh", "${postgres_image}"],
  ["scripts/dev/hardened-release-smoke.sh", "{p}-quality"],
  ["scripts/dev/disposable-site.sh", "$project-migration:latest"],
  ["scripts/dev/disposable-site.sh", "$project-operations:dell"],
  ["scripts/dev/disposable-site.sh", "$project-pilot:dell"],
  ["scripts/dev/disposable-site.sh", "$project-app:latest"],
  ["tests/release/preflight.sh", "scopesigma-release-runtime:fixture"],
];

/** Static policy: every external FROM/image: reference in Dockerfiles, Compose YAML
 * (including `dockerfile_inline`) and shell heredocs is pinned by digest. */
export function baseImagePinProblems(files: ImageSource[]): string[] {
  const problems: string[] = [];
  for (const { path, content } of files) {
    const dockerfile = DOCKERFILE_PATH.test(path);
    if (!dockerfile && !COMPOSE_PATH.test(path) && !path.endsWith(".sh")) continue;
    // Stage names count only inside a real Dockerfile; inline and heredoc Dockerfiles stay independent.
    const stages = new Set<string>();
    const globalArguments = new Map<string, string>();
    let sawFrom = false;
    for (const [index, line] of content.split(/\r?\n/).entries()) {
      const argument = dockerfile && !sawFrom ? line.match(/^\s*ARG\s+([A-Za-z_][A-Za-z_0-9]*)=(\S+)\s*$/) : null;
      if (argument) globalArguments.set(argument[1]!, argument[2]!);
      const from = line.match(/^\s*FROM\s+(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+(\S+))?/i);
      const image = dockerfile ? null : line.match(/^\s*(?:-\s+)?["']?image["']?\s*:\s*(?:&\S+\s+)?["']?([^\s"'#]+)/i);
      const reference = from?.[1] ?? image?.[1];
      if (!reference) continue;
      const variable = reference.match(/^\$\{([A-Za-z_][A-Za-z_0-9]*)\}$/)?.[1];
      const defaultStage = variable ? globalArguments.get(variable)?.toLowerCase() : undefined;
      const local = (from && dockerfile && (reference.toLowerCase() === "scratch" || stages.has(reference.toLowerCase()) || (defaultStage !== undefined && stages.has(defaultStage))))
        || /^[$\w.-]+:local$/.test(reference)
        || APPROVED_LOCAL.some(([file, allowed]) => file === path && allowed === reference);
      if (!local && !PINNED.test(reference)) problems.push(`${path}:${index + 1}: unpinned external image ${reference}`);
      if (from) sawFrom = true;
      if (from?.[2] && dockerfile) stages.add(from[2].toLowerCase());
    }
  }
  return problems;
}
