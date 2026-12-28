export type WorkerKind = "browser" | "serial" | "database";
export type WorkerCounts = Record<WorkerKind, number>;
export interface GateProfile {
  schema?: 1;
  hostRole?: string;
  reserveMiB?: number;
  workerMiB?: Partial<WorkerCounts>;
  caps?: Partial<WorkerCounts>;
  overrides?: Partial<WorkerCounts>;
  suggestion?: { tier: "change" | "full"; workers: WorkerCounts };
}
export interface ResourceSample {
  cpus: number;
  limitBytes: number;
  currentBytes: number | null;
  oomKills: number | null;
  kernelOomKills: number | null;
  swapBytes: number | null;
  memoryStallUs: number | null;
  cpuStallUs: number | null;
}
export interface ResourceOutcome {
  code: number;
  lane?: string;
  command?: string;
  kind?: WorkerKind;
  signal?: string | null;
  output?: string;
  timedOut?: boolean;
  pressured?: boolean;
  assertionFailed?: boolean;
  cancelled?: boolean;
  retryWhole?: boolean;
  oomKills?: number;
}
export interface ResourceAttempt extends Omit<ResourceOutcome, "output"> {
  workers: WorkerCounts;
  pureWorkers: number;
  startBytes: number | null;
  peakBytes: number | null;
  kernelOomKills?: number;
  resource?: string;
}
export interface ResourceSizing {
  workers: WorkerCounts;
  overlap: boolean;
  overlapRecovery: boolean;
  overlapDbWithSerial: boolean;
  reserveMiB: number;
  workerMiB: WorkerCounts;
  headroom: number;
}
export const workerKinds: readonly WorkerKind[];
export const resourceExitCode: 75;
export const maxDownscales: 3;
export const databaseResource: RegExp;
export function probeResources(read?: (path: string) => string | undefined, affinity?: number, vmMemory?: number): ResourceSample;
export function pureUnitWorkers(serialUnitGroups?: number): number;
export function sizeWorkers(sample: Pick<ResourceSample, "cpus" | "limitBytes">, profile?: GateProfile, overrides?: Partial<WorkerCounts>, lowest?: boolean, preferOverlap?: boolean): ResourceSizing;
export function workerOverlap(workers: WorkerCounts, cpus: number, headroom: number, workerMiB: WorkerCounts, lowest?: boolean): Pick<ResourceSizing, "overlap" | "overlapRecovery" | "overlapDbWithSerial">;
export function hasAssertionFailure(output: string): boolean;
export function classifyResourceFailure(outcome: ResourceOutcome): string | undefined;
export function oomKillDelta(before?: Partial<ResourceSample>, after?: Partial<ResourceSample>): number;
export function kernelOomKillDelta(before?: Partial<ResourceSample>, after?: Partial<ResourceSample>): number;
export function observeMemory<T>(run: () => Promise<T>, sample?: () => Partial<ResourceSample>): Promise<{
  result: T;
  before: Partial<ResourceSample>;
  after: Partial<ResourceSample>;
  peakBytes: number | null;
}>;
export function downscale(workers: WorkerCounts, kind?: WorkerKind | readonly WorkerKind[]): WorkerCounts | undefined;
export function runResourceAttempts<T extends ResourceOutcome>(
  initial: WorkerCounts, run: (workers: WorkerCounts) => Promise<T>,
  options: {
    attempts: ResourceAttempt[];
    sample?: () => Partial<ResourceSample>;
    limit?: number;
    claimRetry?: () => boolean;
    record?: (attempt: ResourceAttempt) => void;
  },
): Promise<T & { resource?: string; workers: WorkerCounts }>;
