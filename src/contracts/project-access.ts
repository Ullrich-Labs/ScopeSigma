import type { ProjectRole } from "@/application/project-access";

export const projectRoleLabels = { VIEWER: "Viewer", EDITOR: "Editor", OWNER: "Owner" } as const satisfies Record<ProjectRole, string>;

export type AccessRow = {
  id: string;
  userId: string | null;
  name: string | null;
  email: string | null;
  role: ProjectRole;
};

export type AddedAccess = Omit<AccessRow, "id"> & { grantId: string };

export type AccessHistoryEvent = {
  id: string;
  at: string;
  actor: string;
  person: string;
  role: ProjectRole;
  kind: "granted" | "changed" | "removed" | "activated" | "superseded" | "cutover";
  pending: boolean;
};

export type AdminPerson = {
  id: string;
  name: string;
  email: string | null;
  upn: string | null;
  lastSignedInAt: string | null;
  isSystemAdmin: boolean;
};

export type AdminAccessProject = {
  id: string;
  code: string;
  name: string;
  status: "ACTIVE" | "ARCHIVED";
  hidden: boolean;
  owners: string[];
  people: number;
  pending: number;
};
