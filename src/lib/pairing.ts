import { createHash, randomInt } from "node:crypto";

/** Pairing codes live 10 minutes and are single-use. */
export const PAIRING_CODE_TTL_MS = 10 * 60 * 1000;
export const PAIRING_CODE_LENGTH = 6;

/** A fresh 6-digit pairing code, zero-padded ("004213"). */
export function newPairingCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(PAIRING_CODE_LENGTH, "0");
}

export function isPairingCodeFormat(code: unknown): code is string {
  return typeof code === "string" && /^\d{6}$/.test(code);
}

/**
 * Domain-separated hash so a pairing-code hash can never collide with a
 * sync-token hash (both are SHA-256 hex, stored in different tables).
 */
export function hashPairingCode(code: string): string {
  return createHash("sha256").update(`pairing:${code}`, "utf8").digest("hex");
}
