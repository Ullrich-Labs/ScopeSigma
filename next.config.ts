import type { NextConfig } from "next";
import tracePolicy from "./scripts/dev/standalone-trace-policy.json";
import { IMPORT_BODY_LIMIT } from "./src/domain/project-transfer/transport";

const nextConfig: NextConfig = {
  output: "standalone",
  // Plain Node artifacts are built before Next: recovery worker and HTTP preload.
  outputFileTracingIncludes: { "/*": ["./.recovery-worker/**/*", "./.server-hooks/**/*"] },
  // Keep build-only inputs out while preserving the F-14 standalone file list.
  outputFileTracingExcludes: { "/**": tracePolicy.tracingExcludes },
  // ADR-052: the JSON envelope can double a 10 MiB file; routes enforce this cap.
  experimental: { proxyClientMaxBodySize: IMPORT_BODY_LIMIT },
  // SEC-O-01: the runtime /app tree is read-only; never initialize the image disk cache there.
  // The app uses no next/image; serve images as-is without sharp/libvips.
  images: { unoptimized: true, maximumDiskCacheSize: 0 },
  poweredByHeader: false,
  // Callback URLs carry authorization codes, and front-channel logout carries a session identifier.
  logging: { incomingRequests: { ignore: [/^\/api\/auth(?:[/?]|$)/, /^\/signed-out(?:[/?]|$)/] } },
  reactStrictMode: true,
  // Keep the developer menu from covering workspace controls during local use.
  devIndicators: false,
  // Extra hostnames apply only to Next development assets; production Host checks are separate.
  allowedDevOrigins: [...new Set(["127.0.0.1", "app",
    ...(process.env.SCOPESIGMA_DEV_ORIGINS ?? "").split(",").map(host => host.trim()).filter(Boolean)])],
};

export default nextConfig;
