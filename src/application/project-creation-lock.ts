import { sql } from "drizzle-orm";
import { ApplicationError } from "@/application/errors";
import type { ScopeSigmaDatabase, ScopeSigmaTransaction } from "@/db/client";
import { projects } from "@/db/schema";
import { normalizeControlledName } from "@/domain/project-vocabulary";

export function projectCodeExists(code: string) {
  return new ApplicationError({ code: "PROJECT_CODE_EXISTS", httpStatus: 409, message: `A project with code “${code}” already exists. Choose a different code.` });
}
export function projectCreateBusy() {
  return new ApplicationError({ code: "PROJECT_CREATE_BUSY", httpStatus: 503, retryable: true, message: "Project creation is busy. Retry with the same request." });
}
export function postgresConstraint(error: unknown): string | undefined {
  const seen = new Set<unknown>();
  while (error && typeof error === "object" && !seen.has(error)) {
    seen.add(error);
    if ("constraint" in error && typeof error.constraint === "string") return error.constraint;
    error = "cause" in error ? error.cause : undefined;
  }
}
export async function lockProjectCode(tx: ScopeSigmaTransaction, code: string, timeoutMs: number) {
  await tx.execute(sql`select set_config('lock_timeout', ${`${timeoutMs}ms`}, true)`);
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"scopesigma/project-code:" + normalizeControlledName(code)}))`);
}
export async function requireUnusedProjectCode(reader: Pick<ScopeSigmaDatabase, "select">, code: string) {
  const rows = await reader.select({ code: projects.code }).from(projects);
  if (rows.some(row => normalizeControlledName(row.code) === normalizeControlledName(code))) throw projectCodeExists(code);
}
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  return JSON.stringify(value);
}
