import { parentPort } from "node:worker_threads";
import { RecoveryDiagnostics, type DiagnosticsRequest } from "./recovery-diagnostics";

if (!parentPort) throw new Error("Recovery diagnostics require a worker thread.");
const port = parentPort, diagnostics = new RecoveryDiagnostics();
port.on("message", (request: DiagnosticsRequest) => {
  try { port.postMessage({ result: diagnostics.capture(request) }); }
  catch (error) { port.postMessage({ error: error instanceof Error ? error : new Error(String(error)) }); }
});
