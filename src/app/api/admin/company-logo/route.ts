import { readSignInConfiguration } from "@/config/sign-in";
import { companyLogoErrors, companyLogoMaxBytes, type CompanyLogoMetadata } from "@/contracts/company-logo";
import { getDatabase } from "@/db/client";
import { adminResponse, validateAdminRequest } from "@/application/admin-http";
import { requireAdminSession } from "@/application/admin-session";
import { logoTooLarge, validateCompanyLogo } from "@/application/company-logo-image";
import { changeCompanyLogo, readCompanyLogo } from "@/application/company-logo-service";
import { withDiagnostics } from "@/application/diagnostics/http";
import { ApplicationError } from "@/application/errors";
import { guardWriteRequest } from "@/application/http-request-guard";
import { readRequestBytes } from "@/application/json-body";
import { requestAccess, withSystemAdmin } from "@/application/project-access";
import { assertActorPresent, requestActor } from "@/application/request-actor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function localSession(request: Request) {
  if (readSignInConfiguration().mode === "entra") return undefined;
  if (!request.headers.has("authorization")) {
    throw new ApplicationError({ code: "ADMIN_REQUIRED", httpStatus: 403, message: "A super-admin session is required." });
  }
  return requireAdminSession(request);
}

function preview(logo: CompanyLogoMetadata, bytes: Uint8Array) {
  return { ...logo, preview: `data:${logo.mimeType};base64,${Buffer.from(bytes).toString("base64")}` };
}

async function read(request: Request) {
  return adminResponse(async () => {
    validateAdminRequest(request);
    const session = localSession(request);
    try {
      const logo = await readCompanyLogo(getDatabase());
      if (!logo) return { logo: null };
      const { bytes, ...info } = logo;
      return { logo: preview(info, bytes) };
    } finally { session?.complete(); }
  });
}

async function write(request: Request) {
  return adminResponse(async () => {
    validateAdminRequest(request);
    const session = localSession(request);
    try {
      guardWriteRequest(request, "admin", "bytes");
      try { assertActorPresent(request); }
      catch (error) {
        if (!(error instanceof ApplicationError) || error.code !== "INVALID_ACTOR") throw error;
        throw new ApplicationError({ code: "ACTOR_REQUIRED", httpStatus: 400, message: companyLogoErrors.ACTOR_REQUIRED });
      }
      const db = getDatabase();
      const access = await requestAccess(db, request);
      // Reject local attribution headers in Entra mode before decoding an upload.
      const signedInActor = access.mode === "entra" ? await requestActor(db, request) : undefined;
      const image = request.method === "PUT"
        ? validateCompanyLogo(await readRequestBytes(request, { limit: companyLogoMaxBytes, tooLarge: logoTooLarge }))
        : null;
      session?.assertValid();
      const actor = signedInActor ?? await requestActor(db, request);
      const result = await changeCompanyLogo(db, actor, access, image, session?.assertValid);
      return { replaced: result.replaced, logo: result.logo && image ? preview(result.logo, image.bytes) : null };
    } finally { session?.complete(); }
  });
}

const route = "/api/admin/company-logo";
export const GET = withDiagnostics(route, withSystemAdmin(read));
export const PUT = withDiagnostics(route, withSystemAdmin(write));
export const DELETE = withDiagnostics(route, withSystemAdmin(write));
