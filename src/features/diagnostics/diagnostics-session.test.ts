import { afterEach, expect, it, vi } from "vitest";
import { diagnosticsSessionId } from "./capture";
afterEach(()=>vi.unstubAllGlobals());
it("reuses only a valid capture session id and tolerates unavailable storage",()=>{
  const getItem=vi.fn().mockReturnValue("01900000-0000-7000-8000-000000000001");
  vi.stubGlobal("sessionStorage",{getItem});
  expect(diagnosticsSessionId()).toBe("01900000-0000-7000-8000-000000000001");
  expect(getItem).toHaveBeenCalledWith("scopesigma.diagnostics.session");
  for(const value of [null,"not-a-uuid","01900000-0000-0000-0000-000000000001"]){getItem.mockReturnValue(value);expect(diagnosticsSessionId()).toBeUndefined();}
  getItem.mockImplementation(()=>{throw Error("storage blocked");});expect(diagnosticsSessionId()).toBeUndefined();
});
