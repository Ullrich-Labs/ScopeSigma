import { readdirSync } from "node:fs";
import { join } from "node:path";

// Inspect names including symlinks; do not follow links outside the artifact.
export function assertNoImageLibraries(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.name === "sharp" || entry.name.startsWith("sharp@") ||
        entry.name === "@img" || entry.name.startsWith("@img+") || entry.name.startsWith("libvips")) {
      throw new Error(`Forbidden image library in standalone output: ${path}`);
    }
    if (entry.isDirectory()) assertNoImageLibraries(path);
  }
}
