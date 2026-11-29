import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  hashPairingCode,
  isPairingCodeFormat,
  newPairingCode,
  PAIRING_CODE_TTL_MS,
} from "./pairing.ts";

describe("newPairingCode", () => {
  it("is always 6 digits, zero-padded", () => {
    for (let i = 0; i < 200; i++) {
      expect(newPairingCode()).toMatch(/^\d{6}$/);
    }
  });

  it("is not constant", () => {
    const codes = new Set(Array.from({ length: 100 }, () => newPairingCode()));
    expect(codes.size).toBeGreaterThan(90);
  });
});

describe("isPairingCodeFormat", () => {
  it("accepts exactly 6 digits", () => {
    expect(isPairingCodeFormat("004213")).toBe(true);
    expect(isPairingCodeFormat("123456")).toBe(true);
  });

  it("rejects everything else", () => {
    expect(isPairingCodeFormat("12345")).toBe(false);
    expect(isPairingCodeFormat("1234567")).toBe(false);
    expect(isPairingCodeFormat("12345a")).toBe(false);
    expect(isPairingCodeFormat(123456)).toBe(false);
    expect(isPairingCodeFormat(null)).toBe(false);
    expect(isPairingCodeFormat(undefined)).toBe(false);
  });
});

describe("hashPairingCode", () => {
  it("is deterministic for the same code", () => {
    expect(hashPairingCode("004213")).toBe(hashPairingCode("004213"));
  });

  it("differs per code", () => {
    expect(hashPairingCode("004213")).not.toBe(hashPairingCode("004214"));
  });

  it("is domain-separated from a plain SHA-256 of the code", () => {
    const plain = createHash("sha256").update("004213", "utf8").digest("hex");
    expect(hashPairingCode("004213")).not.toBe(plain);
  });
});

describe("pairing constants", () => {
  it("codes live 10 minutes", () => {
    expect(PAIRING_CODE_TTL_MS).toBe(10 * 60 * 1000);
  });
});
