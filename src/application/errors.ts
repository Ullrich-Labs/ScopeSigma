export class ApplicationError extends Error {
  readonly code: string;
  readonly httpStatus: number;
  readonly retryable: boolean;
  readonly details?: Record<string, unknown>;

  constructor(options: {
    code: string;
    message: string;
    httpStatus: number;
    retryable?: boolean;
    details?: Record<string, unknown>;
  }) {
    super(options.message);
    this.name = "ApplicationError";
    this.code = options.code;
    this.httpStatus = options.httpStatus;
    this.retryable = options.retryable ?? false;
    this.details = options.details;
  }
}

export class NotFoundError extends ApplicationError {
  constructor(message: string, details?: Record<string, unknown>) {
    super({ code: "NOT_FOUND", message, httpStatus: 404, details });
  }
}

export class ValidationError extends ApplicationError {
  constructor(message: string, details?: Record<string, unknown>) {
    super({ code: "VALIDATION_FAILED", message, httpStatus: 422, details });
  }
}

export class ConflictError extends ApplicationError {
  constructor(message: string, details?: Record<string, unknown>) {
    super({ code: "STALE_REVISION", message, httpStatus: 409, details });
  }
}

export class IdempotencyConflictError extends ApplicationError {
  constructor(details: Record<string, unknown>) {
    super({
      code: "IDEMPOTENCY_KEY_REUSED",
      message: "The request ID was already committed for a different project, command or payload.",
      httpStatus: 409,
      details,
    });
  }
}

export class ProjectLockTimeoutError extends ApplicationError {
  constructor(projectId: string) {
    super({
      code: "PROJECT_LOCK_TIMEOUT",
      message: "The project is busy. Retry the mutation.",
      httpStatus: 503,
      retryable: true,
      details: { projectId },
    });
  }
}

export function postgresErrorCode(error: unknown): string | undefined {
  let current: unknown = error;
  const visited = new Set<unknown>();

  while (current && typeof current === "object" && !visited.has(current)) {
    visited.add(current);
    if ("code" in current && typeof current.code === "string") {
      return current.code;
    }
    current = "cause" in current ? current.cause : undefined;
  }

  return undefined;
}

/** PostgreSQL data exceptions (class 22), integrity violations (class 23) and 54000
 * (program limit, e.g. an index row too large) reject the submitted values, so a generic
 * wrapper must not report them as retryable. Callers that can lose a legitimate race on a
 * unique key (request receipts, project codes) handle that constraint first, in context. */
export function isPostgresValidationError(error: unknown): boolean {
  const code = postgresErrorCode(error);
  return code === "54000" || (code !== undefined && /^(22|23)/.test(code));
}

/** node-postgres can report a dead socket without a PostgreSQL/OS error code. */
export function isDatabaseUnavailable(error: unknown): boolean {
  const code = postgresErrorCode(error);
  if (code && (/^(08|40|53)/.test(code) || ["55P03", "57P01", "57P02", "57P03", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EPIPE", "ENOTFOUND", "EHOSTUNREACH", "ENETUNREACH", "EAI_AGAIN"].includes(code))) return true;
  const visited = new Set<unknown>();
  while (error && typeof error === "object" && !visited.has(error)) {
    visited.add(error);
    if (error instanceof Error && /^(Connection terminated(?: unexpectedly)?|Connection ended unexpectedly|Client has encountered a connection error and is not queryable|Connection terminated due to connection timeout|timeout exceeded when trying to connect)$/.test(error.message)) return true;
    error = "cause" in error ? error.cause : undefined;
  }
  return false;
}

