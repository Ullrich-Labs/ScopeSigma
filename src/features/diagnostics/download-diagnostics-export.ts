import { recordAction } from "./capture";
/** Save the existing read-only export, retaining its server filename and delayed blob cleanup. */
export async function downloadDiagnosticsExport(params: URLSearchParams): Promise<{ count: number; cut: boolean }> {
  const response = await fetch(`/api/diagnostics/export?${params}`, { cache: "no-store" });
  if (!response.ok) throw Error("Download failed");
  const blob = await response.blob(), url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = response.headers.get("Content-Disposition")?.match(/filename="([^"]+)"/)?.[1] ?? "scopesigma-diagnostics.txt";
  document.body.appendChild(link); link.click(); link.remove();
  // Firefox and Safari may read the blob after click returns.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  recordAction("export.downloaded");
  return { count: Number(response.headers.get("X-Diagnostics-Count") ?? "0"), cut: response.headers.has("X-Diagnostics-Cut") };
}
