export class AccessRequestError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

export async function fetchAccess<T>(url: string, options: { signal?: AbortSignal; body?: object } = {}): Promise<T> {
  const { body, signal } = options;
  const response = await fetch(url, {
    signal, cache: "no-store",
    ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const result = await response.json();
  if (!response.ok) throw new AccessRequestError(result.error?.code ?? "", result.error?.message ?? "Access could not be saved.");
  return result as T;
}
