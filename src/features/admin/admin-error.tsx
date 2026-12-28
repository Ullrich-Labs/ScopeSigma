import { plainError } from "@/shared/plain-language";

export class AdminRequestError extends Error {
  constructor(readonly originalMessage: string, readonly code: string, readonly details?: unknown) { super(plainError({ code, message: originalMessage })); }
}
export type AdminFailureDetails = { code: string; message: string; details?: unknown } | null;
export function AdminErrorDetails({ failure }: { failure: AdminFailureDetails }) {
  return failure ? <details><summary>Technical details</summary><p>Error reference: {failure.code}</p><p className="admin-hash">{failure.message}</p>{failure.details !== undefined ? <pre className="record-json">{JSON.stringify(failure.details, null, 2)}</pre> : null}</details> : null;
}
