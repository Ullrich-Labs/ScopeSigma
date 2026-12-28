import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SOURCE_REPOSITORY_URL } from "./product-name";
import { USER_MANUAL_PATH } from "./user-manual";

// #767: the app serves the built PM manual from public/ at one fixed address. docs/manuals/build.py writes that copy
// whenever it builds pm-manual (or with `served-manual`); this test catches a rebuilt manual without a refreshed copy.
describe("served user manual", () => {
  const library = readFileSync("docs/manuals/pm-manual.html", "utf8");
  const served = readFileSync(`public${USER_MANUAL_PATH}`, "utf8");

  it("is the built PM manual, with links to other manuals pointing at the source repository", () => {
    const prefix = `${SOURCE_REPOSITORY_URL}/blob/main/docs/manuals/`;
    expect(served.split(prefix).join("")).toBe(library);
    expect(served).not.toMatch(/\b(?:href|src)="(?!https?:|data:|#|mailto:)[^"]+"/);
  });

  it("needs nothing the app's content security policy blocks", () => {
    expect(served).not.toMatch(/<script\b/i);
    expect(served).not.toMatch(/\bsrc="https?:/i);
  });
});
