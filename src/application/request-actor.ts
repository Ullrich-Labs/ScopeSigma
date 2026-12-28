import { ApplicationError } from "@/application/errors";
import { httpFailure } from "@/application/http-error-envelope";
import { ProjectService } from "@/application/project-service";
import { readSignInConfiguration } from "@/config/sign-in";
import { getDatabase, type ScopeSigmaDatabase } from "@/db/client";
import { readAuthCookie, sessionCookie, verifiedSession } from "./auth/session";
import { browserActorSchema } from "@/contracts/local-attribution";

const actorKeyHeader = "X-ScopeSigma-Actor-Key";
const actorNameHeader = "X-ScopeSigma-Actor-Name";
const actors = new WeakMap<Request, { userId: string; name: string }>();

function requestBrowserActor(request: Request) {
  const actorKey = request.headers.get(actorKeyHeader);
  const encodedName = request.headers.get(actorNameHeader);
  let displayName: string | null = null;
  try { displayName = encodedName === null ? null : decodeURIComponent(encodedName); }
  catch { /* The name schema reports the invalid encoded value without reflecting it. */ }
  const result = browserActorSchema.safeParse({ actorKey, displayName });
  if (!result.success) {
    throw new ApplicationError({ code: "INVALID_ACTOR", httpStatus: 400,
      message: "Set Your name in this browser before making changes. Enter 1–80 characters without control characters.",
      details: { issues: result.error.issues.map(issue => ({
        path: [issue.path[0] === "actorKey" ? actorKeyHeader : actorNameHeader],
        message: issue.path[0] === "actorKey" ? "Provide a valid actor UUID with the name header."
          : "Provide a URI-encoded UTF-8 name of 1–80 characters without control characters, with the key header.",
      })) },
    });
  }
  return result.data;
}

export function signInRequired() {
  return new ApplicationError({ code: "SIGN_IN_REQUIRED", message: "Sign in with Microsoft to continue.", httpStatus: 401 });
}

export function hasLocalActorHeaders(request: Request): boolean {
  return request.headers.has(actorKeyHeader) || request.headers.has(actorNameHeader);
}

function rejectLocalActor(request: Request): void {
  if (hasLocalActorHeaders(request)) {
    throw new ApplicationError({ code: "LOCAL_ACTOR_REJECTED", message: "Sign-in supplies the actor for this request.", httpStatus: 400 });
  }
}

export function assertActorPresent(request: Request): void {
  if (readSignInConfiguration().mode === "unprotected-local") {
    requestBrowserActor(request);
  } else if (!readAuthCookie(request, sessionCookie)) {
    throw signInRequired();
  }
}

export async function requestActor(db: ScopeSigmaDatabase, request: Request) {
  const settings = readSignInConfiguration();
  if (settings.mode === "unprotected-local") {
    const browser = requestBrowserActor(request);
    const actor = await new ProjectService(db).ensureLocalUser({ externalKey: `browser:${browser.actorKey}`, name: browser.displayName });
    return { ...actor, assurance: "LOCAL_UNVERIFIED" as const };
  }

  const actor = await signedInRequestActor(db, request, settings.tenantId);
  rejectLocalActor(request);
  return { userId: actor.userId, assurance: "ENTRA_VERIFIED" as const };
}

/** Resolve the Entra principal once even when a write needs both access and attribution. */
export async function signedInRequestActor(db: ScopeSigmaDatabase | (() => ScopeSigmaDatabase), request: Request, tenantId: string) {
  const cached = actors.get(request);
  if (cached) return cached;
  const token = readAuthCookie(request, sessionCookie);
  if (!token) throw signInRequired();
  const actor = await verifiedSession(typeof db === "function" ? db() : db, token, tenantId);
  if (!actor) throw signInRequired();
  actors.set(request, actor);
  return actor;
}

/** Previews and operational writes require an Entra actor but preserve their local-mode behavior. */
export async function requireSignedInActor(request: Request, database = getDatabase): Promise<void> {
  if (readSignInConfiguration().mode === "entra") {
    assertActorPresent(request);
    await requestActor(database(), request);
  }
}

export function withSignedInActor(handler: (request: Request) => Promise<Response>) {
  return async (request: Request) => {
    try {
      await requireSignedInActor(request);
    } catch (error) {
      return httpFailure(error, { unavailable: { code: "SIGN_IN_UNAVAILABLE", message: "Sign-in is unavailable." }, details: false });
    }
    return handler(request);
  };
}

export function diagnosticActor(request: Request) {
  try {
    if (readSignInConfiguration().mode === "unprotected-local") {
      const actor = requestBrowserActor(request);
      return { actor_key: actor.actorKey, actor_name: actor.displayName };
    }
    const actor = actors.get(request);
    if (actor) return { actor_key: actor.userId, actor_name: actor.name };
  } catch { /* Requests without an actor still produce diagnostic summaries. */ }
  return {};
}
