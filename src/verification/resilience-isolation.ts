/** The launcher proves container/volume ownership before marking the app database.
 * Check through the fixture's own connection before constructing any writer.
 * Never include the marker or nonce in errors. */
export function assertResilienceIsolationMarker(comment: string | null | undefined, project: string | undefined, nonce: string | undefined): void {
  if (!project || project !== project.trim() || !/^scopesigma-dev-[a-z0-9][a-z0-9_-]*$/.test(project)
    || !nonce || nonce !== nonce.trim() || !/^[0-9a-f]{32}$/.test(nonce)
    || comment !== `scopesigma-resilience-drill:${project}:${nonce}`) {
    throw new Error("Resilience fixture requires this invocation's isolated database marker.");
  }
}
