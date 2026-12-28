import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import ts from "typescript";
import { withRecoveryWorkerBuildLock } from "./recovery-worker-build-lock";
import { publishRecoveryWorker } from "./recovery-worker-publication";

// Compile the worker's dependency graph with the existing TypeScript toolchain.
// Plain CommonJS keeps the worker independent of Next/tsx loaders in every image.
// Build beside the artifact; identical rebuilds leave published paths intact for readers.
const root = process.cwd(), output = path.join(root, ".recovery-worker"), staging = `${output}.build-${process.pid}`;
await withRecoveryWorkerBuildLock(root, async () => {
  const config = ts.readConfigFile(path.join(root, "tsconfig.json"), ts.sys.readFile);
  if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, "\n"));
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  const program = ts.createProgram([path.join(root, "scripts/ops/recovery-diagnostics-worker.ts")], {
    ...parsed.options, noEmit: false, incremental: false, noCheck: true,
    module: ts.ModuleKind.CommonJS, moduleResolution: ts.ModuleResolutionKind.Node10,
    rootDir: root, outDir: staging, sourceMap: false, declaration: false,
  });
  await rm(staging, { recursive: true, force: true });
  const aliases: ts.TransformerFactory<ts.SourceFile> = context => source => {
    const visit: ts.Visitor = node => {
      if (ts.isStringLiteral(node) && node.parent &&
        (ts.isImportDeclaration(node.parent) || ts.isExportDeclaration(node.parent))) {
        const target = node.text.startsWith("@/") ? path.join(root, "src", node.text.slice(2))
          : node.text === "decimal.js" ? path.join(root, "vendor/decimal.cjs") : undefined;
        if (target) {
          const relative = path.relative(path.dirname(source.fileName), target).split(path.sep).join("/");
          return context.factory.createStringLiteral(relative.startsWith(".") ? relative : `./${relative}`);
        }
      }
      return ts.visitEachChild(node, visit, context);
    };
    return ts.visitNode(source, visit) as ts.SourceFile;
  };
  const result = program.emit(undefined, undefined, undefined, false, { before: [aliases] });
  if (result.emitSkipped || result.diagnostics.length) throw new Error(ts.formatDiagnosticsWithColorAndContext(result.diagnostics, {
    getCanonicalFileName: name => name, getCurrentDirectory: () => root, getNewLine: () => "\n",
  }));
  // Keep the only runtime dependency inside the traced artifact. Next's bundled
  // application dependencies need not be resolvable from a plain Node worker.
  const decimalEntry = createRequire(import.meta.url).resolve("decimal.js");
  await mkdir(path.join(staging, "vendor"), { recursive: true });
  await copyFile(decimalEntry, path.join(staging, "vendor/decimal.cjs"));
  await copyFile(path.join(path.dirname(decimalEntry), "LICENCE.md"), path.join(staging, "vendor/decimal-LICENCE.md"));
  await writeFile(path.join(staging, "package.json"), '{"type":"commonjs"}\n');
  // Record the compiled project sources so source-based runs can refuse a stale artifact.
  // Hash the bytes on disk only if they are the exact text the compiler read; an edit
  // during the build fails it instead of certifying old output with new hashes.
  const sources = program.getSourceFiles()
    .map(file => ({ file: path.relative(root, file.fileName).split(path.sep).join("/"), text: file.text }))
    .filter(({ file }) => !file.startsWith("..") && !file.split("/").includes("node_modules"))
    .sort((a, b) => a.file < b.file ? -1 : a.file > b.file ? 1 : 0);
  const hash = createHash("sha256");
  for (const { file, text } of sources) {
    const bytes = await readFile(path.join(root, file));
    if (bytes.toString("utf8").replace(/^\uFEFF/, "") !== text) throw new Error(`${file} changed during the recovery worker build. Run pnpm recovery:build-worker again.`);
    hash.update(`${file}\0${createHash("sha256").update(bytes).digest("hex")}\n`);
  }
  await writeFile(path.join(staging, "sources.json"), JSON.stringify({ files: sources.map(({ file }) => file), sha256: hash.digest("hex") }) + "\n");
  await publishRecoveryWorker(staging, output);
});
