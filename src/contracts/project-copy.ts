import type { CopyChoices, CopyMapping, NamedCopyChoice } from "@/domain/project-copy/plan";
import type { TransferIssue } from "@/domain/project-transfer/issues";

export interface CopyDestination {
  sourceProjectId: string;
  fromTemplateLibrary?: true;
  sourceItemId: string;
  targetParentId: string | null;
  phaseChoices: CopyChoices;
  resourceChoices: CopyChoices;
  /** D-208: omitted means match by name. */
  departmentChoices?: CopyChoices;
}
export interface CopyPreviewRequest extends CopyDestination { sourceSequence?: number }
export interface CopyCommitRequest extends CopyDestination {
  requestId: string;
  sourceSequence: number;
  targetSequence: number;
  fingerprint: string;
  acknowledgedWarningIds: string[];
}
export interface CopyPreview {
  sourceSequence: number;
  targetSequence: number;
  fingerprint: string;
  canCommit: boolean;
  itemCount: number;
  estimateCount: number;
  phaseMappings: CopyMapping[];
  resourceMappings: CopyMapping[];
  departmentMappings: CopyMapping[];
  targetPhases: Array<NamedCopyChoice & { label: string }>;
  targetResourceTypes: NamedCopyChoice[];
  targetDepartments: NamedCopyChoice[];
  additions: string[];
  warnings: TransferIssue[];
  errors: TransferIssue[];
}
export interface CopyResult {
  projectId: string;
  scopeItemId: string;
  changeSetId: string;
  itemCount: number;
  committedSequence: number;
  replayed: boolean;
}
