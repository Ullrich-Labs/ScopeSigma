import { Client } from "pg";
import { afterEach, expect, it, vi } from "vitest";
import { provisionPurgeRole } from "../../scripts/ops/application-role";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
const owner = "postgresql://owner:private@synthetic/scopesigma";
const publishedPassword = "scopesigma_purge_local_only";
it.each([
  { password: "", allowance: "true" },
  { password: publishedPassword, allowance: "true" },
  { password: publishedPassword, allowance: undefined },
  { password: publishedPassword, allowance: "" },
  { password: publishedPassword, allowance: "false" },
  { password: publishedPassword, allowance: "TRUE" },
  { password: "%73copesigma_purge_local_only", allowance: "false" },
  { password: "scopesigma%5Fpurge%5Flocal%5Fonly", allowance: "false" },
])(
  "shared provisioning checks decoded password before connecting: %j", async ({ password, allowance }) => {
    vi.stubEnv("SCOPESIGMA_ALLOW_LOCAL_DEFAULT_PASSWORDS", allowance);
    const stopped = new Error("Synthetic stop before database access");
    const connect = vi.spyOn(Client.prototype, "connect").mockImplementation(async () => { throw stopped; });
    const allowed = password !== "" && allowance === "true";
    const failure = await provisionPurgeRole(owner, `postgresql://purge:${password}@synthetic/scopesigma`).catch(error => error);
    if (allowed) { expect(failure).toBe(stopped); expect(connect).toHaveBeenCalledOnce(); }
    else { expect(failure.message).toContain(password ? "published purge password" : "nonempty purge password"); expect(connect).not.toHaveBeenCalled(); }
    expect(failure.message).not.toContain("private");
  },
);
