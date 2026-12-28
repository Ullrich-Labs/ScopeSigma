import { withDiagnostics } from "@/application/diagnostics/http";
import { NextResponse } from "next/server";
import { getAboutDetails } from "@/application/about-service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

async function handleGET(..._args: [Request?]) {
  void _args;
  return NextResponse.json(await getAboutDetails(), { headers: { "Cache-Control": "no-store" } });
}

export const GET = withDiagnostics("/api/about", handleGET);
