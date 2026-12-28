import { describe, expect, it } from "vitest";
import { readWorkspaceAddress, workspaceHref } from "./workspace-address";

const read = (query: string) => {
  const params = new URLSearchParams(query);
  return readWorkspaceAddress(name => params.get(name));
};

describe("workspace addresses", () => {
  it("defaults an unknown view to Scope", () => {
    expect(read("project=p&view=other&item=i")).toEqual({ projectId: "p", mode: "daily", selectedId: "i" });
  });

  it("keeps an item in Estimates and ignores it outside Scope and Estimates", () => {
    expect(read("project=p&view=estimates&item=i").selectedId).toBe("i");
    expect(read("project=p&view=plan&item=i")).toEqual({ projectId: "p", mode: "plan", selectedId: null });
  });

  it("keeps a projectless view and drops the item", () => {
    const address = read("view=plan&item=i");
    expect(address).toEqual({ projectId: null, mode: "plan", selectedId: null });
    expect(workspaceHref(new URL("https://workspace.test/?view=plan&item=i#target"), address)).toBe("/?view=plan#target");
  });
});
