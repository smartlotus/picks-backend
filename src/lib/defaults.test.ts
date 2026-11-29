import { describe, expect, it } from "vitest";

import {
  compareVersions,
  isValidCollectionName,
  isValidEmail,
  MAX_PUSH_CHANGES,
  MAX_RECORD_BYTES,
  SYNC_COLLECTIONS,
} from "./defaults.ts";

describe("compareVersions", () => {
  it("returns 0 for equal versions", () => {
    expect(compareVersions("2.0.0", "2.0.0")).toBe(0);
    expect(compareVersions("1.0", "1.0.0")).toBe(0);
  });

  it("orders by each segment", () => {
    expect(compareVersions("1.5.0", "2.0.0")).toBe(-1);
    expect(compareVersions("2.0.0", "1.5.0")).toBe(1);
    expect(compareVersions("2.0.1", "2.0.0")).toBe(1);
    expect(compareVersions("2.0.0", "2.0.10")).toBe(-1);
  });

  it("treats non-numeric segments as 0", () => {
    expect(compareVersions("2.0.x", "2.0.0")).toBe(0);
  });
});

describe("isValidEmail", () => {
  it("accepts ordinary addresses", () => {
    expect(isValidEmail("smartlotus@picks.ccwu.cc")).toBe(true);
    expect(isValidEmail("a@b.co")).toBe(true);
  });

  it("rejects malformed addresses", () => {
    expect(isValidEmail("not-an-email")).toBe(false);
    expect(isValidEmail("a@b")).toBe(false);
    expect(isValidEmail("a b@c.com")).toBe(false);
    expect(isValidEmail("")).toBe(false);
  });
});

describe("isValidCollectionName", () => {
  it("accepts the allowlisted shapes, including camelCase", () => {
    expect(isValidCollectionName("transactions")).toBe(true);
    expect(isValidCollectionName("categoryLimits")).toBe(true);
    expect(isValidCollectionName("chatHistory")).toBe(true);
    expect(isValidCollectionName("category_limits")).toBe(true);
  });

  it("accepts every collection in the allowlist", () => {
    for (const collections of Object.values(SYNC_COLLECTIONS)) {
      for (const name of collections) {
        expect(isValidCollectionName(name)).toBe(true);
      }
    }
  });

  it("rejects injection-shaped names", () => {
    expect(isValidCollectionName("transactions; DROP TABLE")).toBe(false);
    expect(isValidCollectionName("9lives")).toBe(false);
    expect(isValidCollectionName("")).toBe(false);
    expect(isValidCollectionName("a".repeat(65))).toBe(false);
  });
});

describe("sync allowlist", () => {
  it("never includes PickPlan aiSettings (holds the user's API key)", () => {
    expect(SYNC_COLLECTIONS.pickplan).not.toContain("aiSettings");
    expect(Object.values(SYNC_COLLECTIONS).flat()).not.toContain("aiSettings");
  });

  it("keeps the documented limits", () => {
    expect(MAX_PUSH_CHANGES).toBe(200);
    expect(MAX_RECORD_BYTES).toBe(64 * 1024);
  });
});
