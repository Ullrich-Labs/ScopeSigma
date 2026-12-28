import { readFileSync } from "node:fs";

export const performanceLaneManifest = "gate/performance-lane.json";

// The nightly host invokes this loader with plain Node from the served checkout.
export function loadPerformanceLaneConfig(file, configDirectory = new URL("../../config/", import.meta.url)) {
  file ??= new URL(performanceLaneManifest, configDirectory);
  const content = readFileSync(file, "utf8");
  let value;
  try {
    value = JSON.parse(content);
  } catch (error) {
    throw new Error(`${file.pathname}: invalid JSON`, { cause: error });
  }

  const { files, triggers } = value ?? {};
  const isNonemptyString = entry => typeof entry === "string" && entry.length > 0;
  if (!Array.isArray(files) || !files.every(isNonemptyString)) {
    throw new Error(`${file.pathname}: files must be an array of nonempty strings.`);
  }
  // An empty Vitest filter would run the entire serial project.
  if (!files.length) {
    throw new Error(`${file.pathname}: files: No F-19 budget test files found; refusing an unfiltered performance invocation.`);
  }
  if (!Array.isArray(triggers) || !triggers.every(isNonemptyString)) {
    throw new Error(`${file.pathname}: triggers must be an array of nonempty strings.`);
  }
  return { files, triggers };
}
