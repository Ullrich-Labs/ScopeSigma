import { describe, expect, it } from "vitest";
import { todayOffsetText } from "./plan-screen";

describe("Plan summary: today outside the plan (#767)", () => {
  it("says in how many days the plan starts or how many days ago it finished", () => {
    expect(todayOffsetText({ relation: "starts-in", days: 1 })).toBe("Starts in 1 day");
    expect(todayOffsetText({ relation: "starts-in", days: 11 })).toBe("Starts in 11 days");
    expect(todayOffsetText({ relation: "finished-ago", days: 1 })).toBe("Finished 1 day ago");
    expect(todayOffsetText({ relation: "finished-ago", days: 18 })).toBe("Finished 18 days ago");
  });
});
