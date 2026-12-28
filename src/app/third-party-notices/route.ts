export const dynamic = "force-static";

export function GET() {
  // This is a prerender-only input. Access the Node builtin directly so Next's
  // runtime file tracer does not copy the source document into standalone output.
  // The build guard checks that only the static response ships under .next.
  const notices = process.getBuiltinModule("fs").readFileSync("THIRD_PARTY_NOTICES.md", "utf8");
  return new Response(notices, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
}
