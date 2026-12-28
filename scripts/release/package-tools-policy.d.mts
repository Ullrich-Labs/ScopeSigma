export const releaseToolKeep: Set<string>;
export function assertProductionImports(metafile: {
  outputs: Record<string, { imports: { path: string; external?: boolean }[] }>;
}, dependencies: Record<string, string>): void;
interface InstalledDependency {
  path?: string;
  dependencies?: Record<string, InstalledDependency>;
  optionalDependencies?: Record<string, InstalledDependency>;
}
export function productionPackageDirectories(graph: InstalledDependency[]): Set<string>;
