import { z } from "zod";
import type { ProjectHistoryFilters } from "@/contracts/project-history";
import { historyKinds } from "@/shared/project-history-events";
import { ApplicationError } from "./errors";

const instant = z.iso.datetime({ offset: true });
const single = (params: URLSearchParams, name: string): string | undefined => {
  const values = params.getAll(name);
  if (values.length > 1) throw new ApplicationError({ code: "INVALID_REQUEST", message: `Provide at most one ${name}.`, httpStatus: 400 });
  return values[0] || undefined;
};

/** Validates Project history query parameters; the query module receives typed values only. */
export function readHistoryRequest(url: string): { filters: ProjectHistoryFilters; cursor: string | null } {
  const params = new URL(url).searchParams;
  const kinds = params.getAll("kind").map(kind => z.enum(historyKinds).parse(kind));
  const personId = single(params, "person");
  const from = single(params, "from"), to = single(params, "to");
  const filters: ProjectHistoryFilters = {
    ...(personId ? { personId: z.uuid().parse(personId) } : {}),
    ...(from ? { from: instant.parse(from) } : {}),
    ...(to ? { to: instant.parse(to) } : {}),
    ...(kinds.length ? { kinds: [...new Set(kinds)] } : {}),
  };
  if (filters.from && filters.to && Date.parse(filters.from) >= Date.parse(filters.to)) {
    throw new ApplicationError({ code: "INVALID_REQUEST", message: "The start date must be before the end date.", httpStatus: 400 });
  }
  const cursor = single(params, "cursor") ?? null;
  if (cursor !== null && cursor.length > 400) throw new ApplicationError({ code: "INVALID_REQUEST", message: "The history page cursor is not valid. Reload Project history.", httpStatus: 400 });
  return { filters, cursor };
}

export function readEventsCursor(url: string): string | null {
  const cursor = single(new URL(url).searchParams, "cursor") ?? null;
  if (cursor !== null && cursor.length > 400) throw new ApplicationError({ code: "INVALID_REQUEST", message: "The history page cursor is not valid. Reload Project history.", httpStatus: 400 });
  return cursor;
}
