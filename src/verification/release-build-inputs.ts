import { readFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import ts from "typescript";

// next build in the image regenerates these declarations and next-env.d.ts.
// They are generated outputs, deliberately absent from the release source context.
// Exempt only these targets, and only when the importer is exactly next-env.d.ts.
const NEXT_GENERATED_DECLARATIONS = new Set([
  ".next/dev/types/routes.d.ts",
  ".next/dev/types/root-params.d.ts",
  ".next/types/routes.d.ts",
  ".next/types/root-params.d.ts",
]);

/** Checks the actual release selection against the repository's TypeScript resolver. */
export function releaseBuildInputProblems(root: string, files: readonly string[]): string[] {
  root = resolve(root);
  const config = ts.readConfigFile(resolve(root, "tsconfig.json"), ts.sys.readFile);
  if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, "\n"));
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  if (parsed.errors.length) throw new Error(parsed.errors.map(error => ts.flattenDiagnosticMessageText(error.messageText, "\n")).join("\n"));
  const selected = new Set(files.map(file => resolve(root, file)));
  const problems: string[] = [];
  for (const file of files) {
    if (!/\.(?:[cm]?ts|tsx|[cm]?js)$/.test(file)) continue;
    const source = resolve(root, file);
    // Include type-only imports: the image's typecheck still needs their targets.
    const imports = ts.preProcessFile(readFileSync(source, "utf8"), true, true).importedFiles;
    for (const { fileName: specifier } of imports) {
      const localTarget = relative(root, resolve(dirname(source), specifier)).split(sep).join("/");
      if (file === "next-env.d.ts" && NEXT_GENERATED_DECLARATIONS.has(localTarget)) continue;
      // Only a bare package name is a package-manager dependency. A relative,
      // absolute or paths-mapped specifier names a local input wherever it resolves
      // (TypeScript flags any node_modules path as external, so its flag is not used).
      const local = ts.isExternalModuleNameRelative(specifier);
      const alias = Object.keys(parsed.options.paths ?? {}).some(pattern => {
        const star = pattern.indexOf("*");
        return star < 0 ? specifier === pattern : specifier.startsWith(pattern.slice(0, star)) && specifier.endsWith(pattern.slice(star + 1));
      });
      if (!local && !alias) continue; // Package imports belong to the package manager.
      const resolved = ts.resolveModuleName(specifier, source, parsed.options, ts.sys).resolvedModule;
      let target = resolved && resolve(resolved.resolvedFileName);
      if (!target) {
        // Next bundles CSS side-effect imports, which the TS module resolver does
        // not resolve. Still require the exact stylesheet in the build selection.
        const asset = resolve(dirname(source), specifier);
        if (local && specifier.endsWith(".css") && ts.sys.fileExists(asset)) target = asset;
        else {
          problems.push(`${file} -> ${specifier} (unresolved repository import)`);
          continue;
        }
      }
      const name = relative(root, target);
      if (isAbsolute(name) || name === ".." || name.startsWith(`..${sep}`)) {
        problems.push(`${file} -> ${specifier} (resolves outside the repository)`);
        continue;
      }
      if (!selected.has(target)) problems.push(`${file} -> ${name.split(sep).join("/")} (excluded build input)`);
    }
  }
  return problems;
}
