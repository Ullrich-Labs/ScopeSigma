import { pathToFileURL } from "node:url";
import { createLargeSyntheticDataset } from "@/domain/fixtures/synthetic-project";
export const syntheticPreview = () => createLargeSyntheticDataset();
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.stdout.write(JSON.stringify(syntheticPreview().summary, null, 2) + "\n");
