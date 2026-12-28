import { noteDiagnosticError } from "@/application/diagnostics/context";
import { withDiagnostics } from "@/application/diagnostics/http";
import { NextResponse } from "next/server";

import { readEnvironment } from "@/config/environment";
import { getDatabasePool } from "@/db/client";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

async function handleGET(..._args: [Request?]) {
  void _args;
  const environment = readEnvironment();

  if (!environment.DATABASE_URL) {
    return NextResponse.json(
      {
        status: "ok",
        service: "scopesigma",
        runtime: "nodejs",
        database: {
          configured: false,
          status: "not_configured",
        },
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  }

  try {
    await getDatabasePool().query("select 1 as ok");

    return NextResponse.json(
      {
        status: "ok",
        service: "scopesigma",
        runtime: "nodejs",
        database: {
          configured: true,
          status: "available",
        },
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    noteDiagnosticError(error);
    return NextResponse.json(
      {
        status: "unavailable",
        service: "scopesigma",
        runtime: "nodejs",
        database: {
          configured: true,
          status: "unavailable",
        },
      },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const GET = withDiagnostics("/api/health", handleGET);
