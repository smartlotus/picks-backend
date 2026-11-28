import { createHash, randomBytes } from "node:crypto";

import { db } from "../prisma/db.ts";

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
 * or revoked token. Does not write on every request (that would burn one
 * Postgres operation per API call on the Free tier).
 */
export async function authenticate(authHeader: string | undefined | null): Promise<AuthedUser | null> {
  const token = bearerToken(authHeader);
  if (!token) return null;
  const row = await db.orm.public.AuthToken
    .where((t) => t.tokenHash.eq(sha256Hex(token)))
    .first();
  if (!row || row.revokedAt) return null;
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
