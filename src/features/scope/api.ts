import { plainError } from "@/shared/plain-language";
export class WorkspaceRequestError extends Error {
  constructor(message: string, readonly code?: string) { super(message); }
}

export async function readWorkspace<T>(url: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal, cache: "no-store" });
  const value = await response.json();
  if (!response.ok) throw new WorkspaceRequestError(plainError(value.error, response.status, "Could not load the project workspace. Try again."), value.error?.code);
  return value as T;
}
