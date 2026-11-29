import { describe, expect, it } from "vitest";

import { bearerToken, newSyncToken, sha256Hex } from "./auth.ts";

describe("sha256Hex", () => {
  it("matches the known SHA-256 vector", () => {
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
});

describe("bearerToken", () => {
  it("extracts the token", () => {
    expect(bearerToken("Bearer abc123")).toBe("abc123");
    expect(bearerToken("Bearer   abc123  ")).toBe("abc123");
  });

  it("rejects missing or malformed headers", () => {
    expect(bearerToken(undefined)).toBeNull();
    expect(bearerToken(null)).toBeNull();
    expect(bearerToken("")).toBeNull();
    expect(bearerToken("Basic abc123")).toBeNull();
    expect(bearerToken("Bearer")).toBeNull();
  });
});

describe("newSyncToken", () => {
  it("is a 43-char base64url string (256-bit)", () => {
    const token = newSyncToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("is unique", () => {
    const tokens = new Set(Array.from({ length: 100 }, () => newSyncToken()));
    expect(tokens.size).toBe(100);
  });
});
