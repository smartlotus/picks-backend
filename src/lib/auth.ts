import { createHash, randomBytes } from "node:crypto";

import { db } from "../prisma/db.ts";
import { hashPairingCode, newPairingCode, PAIRING_CODE_TTL_MS } from "./pairing.ts";

export function sha256Hex(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** A fresh sync token. Shown to the client once; only its hash is stored. */
export function newSyncToken(): string {
  return randomBytes(32).toString("base64url");
}

export function bearerToken(authHeader: string | undefined | null): string | null {
  if (!authHeader) return null;
  const match = /^Bearer\s+(.+)$/.exec(authHeader.trim());
  return match ? match[1]!.trim() : null;
}

export interface AuthedUser {
  userId: string;
  tokenId: string;
}

/**
 * Resolve a Bearer token to its user. Returns null for a missing, unknown
 * or revoked token. `lastUsedAt` is refreshed at most once a day per token
 * (a write per request would burn one Postgres operation per API call on
 * the Free tier); a failed refresh never fails the authentication itself.
 */
export async function authenticate(authHeader: string | undefined | null): Promise<AuthedUser | null> {
  const token = bearerToken(authHeader);
  if (!token) return null;
  const row = await db.orm.public.AuthToken
    .where((t) => t.tokenHash.eq(sha256Hex(token)))
    .first();
  if (!row || row.revokedAt) return null;
  const lastUsed = row.lastUsedAt?.getTime() ?? 0;
  if (Date.now() - lastUsed > 24 * 60 * 60 * 1000) {
    try {
      await db.orm.public.AuthToken.where({ id: row.id }).update({ lastUsedAt: new Date() });
    } catch {
      // Best-effort bookkeeping only; the token is still valid.
    }
  }
  return { userId: row.userId, tokenId: row.id };
}

export async function createTokenForUser(
  userId: string,
  opts: { deviceId?: string; deviceName?: string; app?: string },
): Promise<{ token: string; tokenId: string }> {
  const token = newSyncToken();
  const row = await db.orm.public.AuthToken.create({
    userId,
    tokenHash: sha256Hex(token),
    deviceId: opts.deviceId ?? null,
    deviceName: opts.deviceName ?? null,
    app: opts.app ?? null,
    lastUsedAt: new Date(),
  });
  return { token, tokenId: row.id };
}

/** Revoke one token (by id). Used by rotation. */
export async function revokeToken(tokenId: string): Promise<void> {
  await db.orm.public.AuthToken.where({ id: tokenId }).update({ revokedAt: new Date() });
}

// ---------------------------------------------------------------------------
// Pairing codes: let a new device join an existing email user, without
// letting anyone who merely knows the email take the account over.
// ---------------------------------------------------------------------------

/**
 * Issue a 6-digit pairing code for a user. Only one unused code is active
 * at a time — issuing a new one drops any previous unused codes. Returns
 * the plaintext code (shown once, on the already-authed device) and its
 * expiry; only the hash is stored.
 */
export async function issuePairingCode(
  userId: string,
): Promise<{ code: string; expiresAt: Date }> {
  const code = newPairingCode();
  const expiresAt = new Date(Date.now() + PAIRING_CODE_TTL_MS);
  await db.orm.public.PairingCode.where((p) => p.userId.eq(userId))
    .where((p) => p.usedAt.isNull())
    .deleteAndCount();
  await db.orm.public.PairingCode.create({
    userId,
    codeHash: hashPairingCode(code),
    expiresAt,
  });
  return { code, expiresAt };
}

/**
 * Check a pairing code for a user. Single-use: a code that matches,
 * belongs to this user, is unused and unexpired is marked used and
 * returns true. Anything else returns false (no reason is leaked).
 */
export async function verifyPairingCode(userId: string, code: string): Promise<boolean> {
  const row = await db.orm.public.PairingCode
    .where((p) => p.codeHash.eq(hashPairingCode(code)))
    .first();
  if (!row || row.userId !== userId || row.usedAt || row.expiresAt.getTime() <= Date.now()) {
    return false;
  }
  await db.orm.public.PairingCode.where({ id: row.id }).update({ usedAt: new Date() });
  return true;
}

/**
 * Delete a user and everything that identifies them: tokens, pairing
 * codes and sync records. Feedback rows are kept but anonymized
 * (`userId` set to null) so support history survives without the user.
 */
export async function deleteUserAccount(userId: string): Promise<void> {
  await db.orm.public.PairingCode.where((p) => p.userId.eq(userId)).deleteAndCount();
  await db.orm.public.AuthToken.where((t) => t.userId.eq(userId)).deleteAndCount();
  await db.orm.public.SyncRecord.where((r) => r.userId.eq(userId)).deleteAndCount();
  await db.orm.public.Feedback.where((f) => f.userId.eq(userId)).update({ userId: null });
  await db.orm.public.User.where({ id: userId }).delete();
}
