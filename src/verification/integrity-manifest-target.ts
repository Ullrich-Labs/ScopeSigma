/** Restrict both migration and cleanup to this generator invocation's scratch DB. */
export function assertIntegrityManifestTarget(connectionString: string, scratchName: string): string {
  const url = new URL(connectionString);
  if (scratchName !== scratchName.trim() || !/^scopesigma_integrity_manifest_[a-f0-9]{32}$/.test(scratchName)
    || !["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname
    || url.pathname !== `/${scratchName}` || url.search || url.hash) {
    throw new Error("Integrity manifest generation may only migrate or drop its own scratch database.");
  }
  return scratchName;
}
