export interface AboutMigration {
  status: "available" | "unavailable";
  appliedCount: number | null;
  latestId: number | null;
  latestCreatedAt: string;
}

export interface AboutDetails {
  releaseLabel: string;
  sourceRevision: string;
  sourceRevisionShort: string;
  sourceDirty: string;
  sourceCommittedAt: string;
  serverStartedAt: string;
  migration: AboutMigration;
  nodeVersion: string;
  nextVersion: string;
}
