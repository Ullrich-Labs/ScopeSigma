import type { ConfiguredDefinition } from "@/domain/calculators/configured-definition";
import type { WorkspaceProject } from "@/contracts/scope-workspace";

export type DefinitionState = "DRAFT" | "PUBLISHED" | "RETIRED";
export interface CatalogueModel {
  configuredDefinition?: ConfiguredDefinition | null;
  id: string; familyKey: string; name: string; version: string; status: DefinitionState;
  offeredForNewEstimates: boolean; usedByCurrentEstimates: number;
  publishedBy: string | null; publishedAt: string | null; implementationReference: string;
  inputSchemaJson: Record<string, unknown>;
  componentManifestJson: {
    components: Array<{ key: string; label: string; metricCategory: string }>;
    allocationTargets: Array<{ key: string; label: string; metricCategory: string; policy: string }>;
  };
  roundingManifestJson: Record<string, unknown>;
  lookupSetVersionIds: string[];
  lookupAssociationBasis: string;
}
export interface CatalogueLookup {
  id: string; key: string; name: string; version: string; status: DefinitionState;
  publishedBy: string | null; publishedAt: string | null;
  entries: Array<{ key: string; inputJson: Record<string, unknown>; outputJson: Record<string, unknown>; sortOrder: number }>;
}
export interface CalculatorCatalogue {
  project: WorkspaceProject; sequence: number; models: CatalogueModel[]; lookups: CatalogueLookup[];
}
