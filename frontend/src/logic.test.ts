import { describe, expect, it, vi } from "vitest";
import { attemptFor } from "./api";
import { sameDay } from "./format";

vi.stubEnv("TZ", "America/Denver");

describe("sending again", () => {
  it("keeps the id for the same content only", () => {
    const first = attemptFor({ content: "", id: "" }, "On it");
    expect(first.id).toMatch(/^[0-9a-f]{32}$/);
    expect(attemptFor(first, "On it")).toBe(first);
    // An edited reply under the old id would be answered with the old reply and dropped.
    expect(attemptFor(first, "On it, back tomorrow").id).not.toBe(first.id);
  });
});

describe("day dividers", () => {
  it("follow the reader's calendar, not UTC", () => {
    // 5:30 PM and 7:30 PM in Denver: two dates in UTC, one evening for the agent.
    expect(sameDay("2026-12-22T23:30:00+00:00", "2026-12-23T02:30:00+00:00")).toBe(true);
    // 11:30 PM and 12:30 AM: one date in UTC, two days for the agent.
    expect(sameDay("2026-12-23T06:30:00+00:00", "2026-12-23T07:30:00+00:00")).toBe(false);
  });
});
