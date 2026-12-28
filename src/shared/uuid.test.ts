import { describe, expect, it } from "vitest";

import { isUuidV7, newUuidV7 } from "./uuid";

describe("UUIDv7 generation", () => {
  it("generates RFC UUID version 7 identifiers", () => {
    const first = newUuidV7();
    const second = newUuidV7();

    expect(isUuidV7(first)).toBe(true);
    expect(isUuidV7(second)).toBe(true);
    expect(first).not.toBe(second);
  });
});
