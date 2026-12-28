import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { projectTransferDocumentSchema, transferGroupSchema, transferPhaseSchema, transferScopeItemSchema } from "../../src/contracts/project-transfer";

export function generateProjectTransferSchema(): string {
  // A local registry names recursive lazy nodes without mutating the contract/global registry.
  const metadata = z.registry<{ id: string }>();
  metadata.add(transferPhaseSchema, { id: "phase" });
  metadata.add(transferGroupSchema, { id: "rootGroup" });
  metadata.add(transferScopeItemSchema, { id: "scopeItem" });
  // Describe submitted files before parsing fills in defaults.
  const schema = z.toJSONSchema(projectTransferDocumentSchema, { target: "draft-2020-12", io: "input", metadata, cycles: "ref", reused: "inline" });
  return JSON.stringify(schema, null, 2) + "\n";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await writeFile(new URL("../../docs/templates/ai-project-intake/scopesigma-project-transfer.schema.json", import.meta.url), generateProjectTransferSchema());
}
