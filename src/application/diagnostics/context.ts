import { AsyncLocalStorage } from "node:async_hooks";
import { sanitizeError } from "./sanitizer";
export const diagnosticContext = new AsyncLocalStorage<{ error?: unknown }>();
/** Store only approved fields; messages and response bodies never enter context. */
export function noteDiagnosticError(error: unknown) {
  const context = diagnosticContext.getStore();
  if (!context || context.error) return;
  try {
    const clean = sanitizeError(error);
    context.error = { name: clean.error_name, code: clean.error_code, stack: clean.error_stack };
  } catch { /* Diagnostic fields must never interfere with response mapping. */ }
}
