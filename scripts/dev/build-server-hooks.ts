import { mkdir, readFile, writeFile } from "node:fs/promises";
import ts from "typescript";

// Plain Node preloads must work in the standalone image without TypeScript loaders.
await mkdir(".server-hooks", { recursive: true });
await writeFile(".server-hooks/package.json", '{"type":"commonjs"}\n');
for (const name of ["request-body-limits", "download-archives", "anti-framing", "request-host", "sign-in", "client-address", "node-response-headers"]) {
  const directory = name === "request-body-limits" ? "contracts" : "config";
  const source = await readFile(`src/${directory}/${name}.ts`, "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
  } });
  await writeFile(`.server-hooks/${name}.js`, outputText.replace('../shared/product-name', './shared/product-name')
    .replace('../contracts/request-body-limits', './request-body-limits'));
}

await mkdir(".server-hooks/shared", { recursive: true });
const product = await readFile("src/shared/product-name.ts", "utf8");
await writeFile(".server-hooks/shared/product-name.js", ts.transpileModule(product, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText);
