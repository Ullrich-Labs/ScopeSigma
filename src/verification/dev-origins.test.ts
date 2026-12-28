import { afterEach, expect, it, vi } from "vitest";
afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });
it("adds explicitly configured developer hostnames to loopback and Compose defaults", async () => {
  vi.stubEnv("SCOPESIGMA_DEV_ORIGINS", "dev.example.test, tunnel.example.test, ,dev.example.test");
  const { default: config } = await import("../../next.config");
  expect(config.allowedDevOrigins).toEqual(["127.0.0.1", "app", "dev.example.test", "tunnel.example.test"]);
});
it("uses only local defaults without a developer override", async () => {
  vi.stubEnv("SCOPESIGMA_DEV_ORIGINS", "");
  const { default: config } = await import("../../next.config");
  expect(config.allowedDevOrigins).toEqual(["127.0.0.1", "app"]);
});
