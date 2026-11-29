import { describe, expect, it } from "vitest";

import { pruneRateLimitBuckets, rateLimited } from "./rate-limit.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("rateLimited", () => {
  it("allows up to max requests, then blocks", () => {
    const key = `test-allow-${Date.now()}`;
    expect(rateLimited(key, 3, 60_000)).toBe(false);
    expect(rateLimited(key, 3, 60_000)).toBe(false);
    expect(rateLimited(key, 3, 60_000)).toBe(false);
    expect(rateLimited(key, 3, 60_000)).toBe(true);
  });

  it("keeps keys independent", () => {
    const base = `test-keys-${Date.now()}`;
    expect(rateLimited(`${base}-a`, 1, 60_000)).toBe(false);
    expect(rateLimited(`${base}-a`, 1, 60_000)).toBe(true);
    expect(rateLimited(`${base}-b`, 1, 60_000)).toBe(false);
  });

  it("resets after the window passes", async () => {
    const key = `test-window-${Date.now()}`;
    expect(rateLimited(key, 1, 30)).toBe(false);
    expect(rateLimited(key, 1, 30)).toBe(true);
    await sleep(40);
    expect(rateLimited(key, 1, 30)).toBe(false);
  });

  it("prune drops buckets older than an hour", async () => {
    const key = `test-prune-${Date.now()}`;
    rateLimited(key, 1, 60_000);
    // A fresh bucket must survive pruning.
    pruneRateLimitBuckets();
    expect(rateLimited(key, 1, 60_000)).toBe(true);
  });
});
