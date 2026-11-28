import { serve } from "@hono/node-server";
import { and } from "@prisma/orm-postgres/orm-client";
import { Hono, type Context } from "hono";

import { authenticate, bearerToken, createTokenForUser, revokeToken, sha256Hex } from "./lib/auth.ts";
import {
  CONFIG_SCOPES,
  DEFAULT_CONFIG,
  FEEDBACK_APPS,
  MAX_BODY_BYTES,
  MAX_PUSH_CHANGES,
  MAX_RECORD_BYTES,
  SYNC_APPS,
  SYNC_COLLECTIONS,
  compareVersions,
  isValidCollectionName,
  isValidEmail,
  type SyncApp,
} from "./lib/defaults.ts";
import { rateLimited } from "./lib/rate-limit.ts";
import { db } from "./prisma/db.ts";
import { seed } from "./prisma/seed.ts";

const VERSION = "1.0.0";
const ALLOWED_ORIGINS = ["https://picks.ccwu.cc"];

function isAllowedOrigin(origin: string | undefined): origin is string {
  if (!origin) return false;
  if (ALLOWED_ORIGINS.includes(origin)) return true;
  try {
    const url = new URL(origin);
    return (
      (url.hostname === "localhost" || url.hostname === "127.0.0.1") &&
      (url.protocol === "http:" || url.protocol === "https:")
    );
  } catch {
    return false;
  }
}

function clientIp(c: { req: { header: (name: string) => string | undefined } }): string {
  return (
    c.req.header("cf-connecting-ip") ??
    c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown"
  );
}

type ErrorCode =
  | "bad_request"
  | "unauthorized"
  | "not_found"
  | "too_many_requests"
  | "payload_too_large"
  | "internal";

function fail(status: 400 | 401 | 404 | 413 | 429 | 500, code: ErrorCode, message: string) {
  return { status, body: { error: { code, message } } };
}

const app = new Hono();

// CORS: picks.ccwu.cc and localhost only. Everything else gets no CORS
// headers (the API still answers same-origin / curl requests).
app.use("*", async (c, next) => {
  const origin = c.req.header("Origin");
  if (isAllowedOrigin(origin)) {
    c.header("Access-Control-Allow-Origin", origin);
    c.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    c.header("Access-Control-Allow-Headers", "Authorization, Content-Type");
    c.header("Access-Control-Max-Age", "86400");
  }
  if (c.req.method === "OPTIONS") return c.body(null, 204);
  await next();
});

// 1 MB JSON body limit (also enforced per-record on sync push).
app.use("*", async (c, next) => {
  const len = Number(c.req.header("Content-Length") ?? 0);
  if (Number.isFinite(len) && len > MAX_BODY_BYTES) {
    const { status, body } = fail(413, "payload_too_large", "Request body exceeds 1 MB");
    return c.json(body, status);
  }
  await next();
});

app.onError((error, c) => {
  console.error("Unhandled error:", error);
  return c.json({ error: { code: "internal", message: "Internal server error" } }, 500);
});

async function readJson(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return undefined;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asNonEmptyString(value: unknown, max = 512): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= max ? trimmed : null;
}

type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

/** Normalize arbitrary parsed JSON into the ORM's JsonValue shape. */
function toJsonValue(value: unknown): JsonValue {
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value)) return value.map(toJsonValue);
  if (typeof value === "object") {
    const out: { [key: string]: JsonValue } = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = toJsonValue(v);
    return out;
  }
  return null;
}

function parseDateInput(value: unknown): Date | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof value === "string" && value.length > 0) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Root + health
// ---------------------------------------------------------------------------

const ENDPOINTS = [
  "GET /",
  "GET /health",
  "POST /v1/auth/register",
  "POST /v1/auth/rotate",
  "POST /v1/sync/pull",
  "POST /v1/sync/push",
  "POST /v1/feedback",
  "GET /v1/config?app=<pickbank|pickplan|pickup|website>",
  "GET /v1/versions/:app?current=<version>",
];

app.get("/", (c) =>
  c.json({ name: "picks-backend", version: VERSION, endpoints: ENDPOINTS }),
);

app.get("/health", (c) =>
  c.json({ ok: true, time: new Date().toISOString(), version: VERSION }),
);

// ---------------------------------------------------------------------------
// Auth: POST /v1/auth/register, POST /v1/auth/rotate
// ---------------------------------------------------------------------------

app.post("/v1/auth/register", async (c) => {
  if (rateLimited(`auth:register:${clientIp(c)}`, 10, 60 * 60 * 1000)) {
    const { status, body } = fail(429, "too_many_requests", "Too many registrations from this address");
    return c.json(body, status);
  }
  const body = asRecord(await readJson(c));
  if (!body) {
    const { status, body: err } = fail(400, "bad_request", "Invalid JSON body");
    return c.json(err, status);
  }
  const deviceId = asNonEmptyString(body.deviceId, 128);
  const deviceName =
    typeof body.deviceName === "string" ? body.deviceName.slice(0, 128) : null;
  const email =
    typeof body.email === "string" && body.email.length > 0 ? body.email.trim() : null;
  if (email && !isValidEmail(email)) {
    const { status, body: err } = fail(400, "bad_request", "Invalid email address");
    return c.json(err, status);
  }
  const displayName =
    typeof body.displayName === "string" ? body.displayName.trim().slice(0, 100) : null;
  const appRaw = typeof body.app === "string" ? body.app : null;
  if (appRaw && ![...SYNC_APPS, "website"].includes(appRaw)) {
    const { status, body: err } = fail(400, "bad_request", "Unknown app");
    return c.json(err, status);
  }
  if (!deviceId) {
    const { status, body: err } = fail(400, "bad_request", "deviceId is required");
    return c.json(err, status);
  }

  // Reuse the user when the email already exists; otherwise create one.
  // Device-only registration (no email) creates a fresh user each time —
  // iOS must register once and keep the token in the Keychain.
  let userId: string;
  if (email) {
    const existing = await db.orm.public.User.where((u) => u.email.eq(email)).first();
    if (existing) {
      userId = existing.id;
      if (displayName) {
        await db.orm.public.User.where({ id: userId }).update({ displayName });
      }
    } else {
      const created = await db.orm.public.User.create({
        email,
        displayName: displayName ?? null,
      });
      userId = created.id;
    }
  } else {
    const created = await db.orm.public.User.create({ displayName: displayName ?? null });
    userId = created.id;
  }

  const { token } = await createTokenForUser(userId, {
    deviceId,
    deviceName: deviceName ?? undefined,
    app: appRaw ?? undefined,
  });
  return c.json(
    {
      token,
      userId,
      tokenNote: "Store this token in the iOS Keychain. It is shown once and cannot be recovered.",
    },
    201,
  );
});

app.post("/v1/auth/rotate", async (c) => {
  const authed = await authenticate(c.req.header("Authorization"));
  if (!authed) {
    const { status, body } = fail(401, "unauthorized", "Missing or invalid Bearer token");
    return c.json(body, status);
  }
  if (rateLimited(`auth:rotate:${authed.userId}`, 10, 60 * 60 * 1000)) {
    const { status, body } = fail(429, "too_many_requests", "Too many rotations for this user");
    return c.json(body, status);
  }
  const old = await db.orm.public.AuthToken.where({ id: authed.tokenId }).first();
  await revokeToken(authed.tokenId);
  const { token } = await createTokenForUser(authed.userId, {
    deviceId: old?.deviceId ?? undefined,
    deviceName: old?.deviceName ?? undefined,
    app: old?.app ?? undefined,
  });
  return c.json({ token, userId: authed.userId });
});

// ---------------------------------------------------------------------------
// Sync: POST /v1/sync/pull, POST /v1/sync/push
// ---------------------------------------------------------------------------

interface SyncRecordOut {
  collection: string;
  recordId: string;
  data: unknown;
  version: number;
  updatedAt: string;
  deleted: boolean;
}

function serializeRecord(row: {
  collection: string;
  recordId: string;
  data: unknown;
  version: number;
  updatedAt: Date;
  deletedAt: Date | null;
}): SyncRecordOut {
  return {
    collection: row.collection,
    recordId: row.recordId,
    data: row.deletedAt ? null : row.data,
    version: row.version,
    updatedAt: row.updatedAt.toISOString(),
    deleted: row.deletedAt !== null,
  };
}

app.post("/v1/sync/pull", async (c) => {
  const authed = await authenticate(c.req.header("Authorization"));
  if (!authed) {
    const { status, body } = fail(401, "unauthorized", "Missing or invalid Bearer token");
    return c.json(body, status);
  }
  const body = asRecord(await readJson(c));
  if (!body) {
    const { status, body: err } = fail(400, "bad_request", "Invalid JSON body");
    return c.json(err, status);
  }
  const app = typeof body.app === "string" ? body.app : null;
  if (!app || !(SYNC_APPS as readonly string[]).includes(app)) {
    const { status, body: err } = fail(400, "bad_request", "app must be pickbank, pickplan or pickup");
    return c.json(err, status);
  }
  const collection =
    typeof body.collection === "string" && body.collection.length > 0 ? body.collection : null;
  if (collection) {
    const allowed = SYNC_COLLECTIONS[app as SyncApp];
    if (!isValidCollectionName(collection) || !allowed.includes(collection)) {
      const { status, body: err } = fail(400, "bad_request", `Unknown collection for ${app}`);
      return c.json(err, status);
    }
  }
  const since = body.since !== undefined ? parseDateInput(body.since) : null;
  if (body.since !== undefined && !since) {
    const { status, body: err } = fail(400, "bad_request", "since must be an ISO date or epoch ms");
    return c.json(err, status);
  }

  let query = db.orm.public.SyncRecord
    .where((r) => r.userId.eq(authed.userId))
    .where((r) => r.app.eq(app));
  if (collection) query = query.where((r) => r.collection.eq(collection));
  if (since) query = query.where((r) => r.updatedAt.gt(since));

  const rows = await query
    .select("collection", "recordId", "data", "version", "updatedAt", "deletedAt")
    .orderBy((r) => r.updatedAt.asc())
    .limit(500)
    .all();

  return c.json({
    records: rows.map(serializeRecord),
    serverTime: new Date().toISOString(),
  });
});

interface PushChange {
  collection: string;
  recordId: string;
  data: unknown;
  version: number;
  deleted?: boolean;
  updatedAt?: string | number;
}

app.post("/v1/sync/push", async (c) => {
  const authed = await authenticate(c.req.header("Authorization"));
  if (!authed) {
    const { status, body } = fail(401, "unauthorized", "Missing or invalid Bearer token");
    return c.json(body, status);
  }
  if (rateLimited(`sync:push:${authed.userId}`, 120, 60 * 60 * 1000)) {
    const { status, body } = fail(429, "too_many_requests", "Too many pushes for this user");
    return c.json(body, status);
  }
  const body = asRecord(await readJson(c));
  if (!body) {
    const { status, body: err } = fail(400, "bad_request", "Invalid JSON body");
    return c.json(err, status);
  }
  const app = typeof body.app === "string" ? body.app : null;
  if (!app || !(SYNC_APPS as readonly string[]).includes(app)) {
    const { status, body: err } = fail(400, "bad_request", "app must be pickbank, pickplan or pickup");
    return c.json(err, status);
  }
  const changes = body.changes;
  if (!Array.isArray(changes) || changes.length === 0) {
    const { status, body: err } = fail(400, "bad_request", "changes must be a non-empty array");
    return c.json(err, status);
  }
  if (changes.length > MAX_PUSH_CHANGES) {
    const { status, body: err } = fail(
      400,
      "bad_request",
      `At most ${MAX_PUSH_CHANGES} changes per push`,
    );
    return c.json(err, status);
  }

  const allowed = SYNC_COLLECTIONS[app as SyncApp];
  const accepted: string[] = [];
  const conflicts: SyncRecordOut[] = [];

  for (const raw of changes as unknown[]) {
    const change = asRecord(raw) as PushChange | null;
    if (!change) {
      const { status, body: err } = fail(400, "bad_request", "Each change must be an object");
      return c.json(err, status);
    }
    const collection = change.collection;
    const recordId = typeof change.recordId === "string" ? change.recordId : null;
    if (
      typeof collection !== "string" ||
      !isValidCollectionName(collection) ||
      !allowed.includes(collection) ||
      !recordId ||
      recordId.length > 128 ||
      !Number.isInteger(change.version) ||
      change.version < 1
    ) {
      const { status, body: err } = fail(
        400,
        "bad_request",
        "Each change needs a known collection, a recordId (<=128 chars) and version >= 1",
      );
      return c.json(err, status);
    }
    if (change.data === undefined || change.data === null) {
      if (!change.deleted) {
        const { status, body: err } = fail(400, "bad_request", "data is required unless deleted is true");
        return c.json(err, status);
      }
    }
    const dataSize = change.data === undefined ? 0 : JSON.stringify(change.data).length;
    if (dataSize > MAX_RECORD_BYTES) {
      const { status, body: err } = fail(
        400,
        "bad_request",
        `Record ${recordId} exceeds ${MAX_RECORD_BYTES} bytes`,
      );
      return c.json(err, status);
    }
    const clientUpdatedAt =
      change.updatedAt !== undefined ? parseDateInput(change.updatedAt) : null;
    if (change.updatedAt !== undefined && !clientUpdatedAt) {
      const { status, body: err } = fail(400, "bad_request", "updatedAt must be an ISO date or epoch ms");
      return c.json(err, status);
    }
    const deleted = change.deleted === true;

    const existing = await db.orm.public.SyncRecord
      .where((r) =>
        and(
          r.userId.eq(authed.userId),
          r.app.eq(app),
          r.collection.eq(collection),
          r.recordId.eq(recordId),
        ),
      )
      .first();

    if (!existing) {
      await db.orm.public.SyncRecord.create({
        userId: authed.userId,
        app,
        collection,
        recordId,
        data: toJsonValue(change.data ?? {}),
        version: change.version,
        deletedAt: deleted ? new Date() : null,
      });
      accepted.push(recordId);
      continue;
    }

    // Conflict resolution: higher version wins; on a version tie the
    // newer updatedAt wins; otherwise the server wins.
    const serverWins =
      change.version < existing.version ||
      (change.version === existing.version &&
        (!clientUpdatedAt || clientUpdatedAt.getTime() <= existing.updatedAt.getTime()));
    if (serverWins) {
      conflicts.push(serializeRecord(existing));
      continue;
    }
    await db.orm.public.SyncRecord.where({ id: existing.id }).update({
      data: change.data === undefined ? existing.data : toJsonValue(change.data),
      version: change.version,
      deletedAt: deleted ? new Date() : null,
    });
    accepted.push(recordId);
  }

  return c.json({ accepted, conflicts, serverTime: new Date().toISOString() });
});

// ---------------------------------------------------------------------------
// Feedback: POST /v1/feedback (no auth required)
// ---------------------------------------------------------------------------

app.post("/v1/feedback", async (c) => {
  if (rateLimited(`feedback:${clientIp(c)}`, 5, 60 * 60 * 1000)) {
    const { status, body } = fail(429, "too_many_requests", "Too many feedback submissions from this address");
    return c.json(body, status);
  }
  const body = asRecord(await readJson(c));
  if (!body) {
    const { status, body: err } = fail(400, "bad_request", "Invalid JSON body");
    return c.json(err, status);
  }
  const app = typeof body.app === "string" ? body.app : null;
  if (!app || !(FEEDBACK_APPS as readonly string[]).includes(app)) {
    const { status, body: err } = fail(400, "bad_request", "app must be pickbank, pickplan, pickup or website");
    return c.json(err, status);
  }
  const message = asNonEmptyString(body.message, 2000);
  if (!message) {
    const { status, body: err } = fail(400, "bad_request", "message is required (1-2000 chars)");
    return c.json(err, status);
  }
  // Basic spam guard: reject link-stuffed messages.
  const urlCount = (message.match(/https?:\/\//g) ?? []).length;
  if (urlCount > 3) {
    const { status, body: err } = fail(400, "bad_request", "Too many links in feedback");
    return c.json(err, status);
  }
  const category =
    typeof body.category === "string" && body.category.length > 0
      ? body.category.slice(0, 64)
      : "general";
  const contactEmail =
    typeof body.contactEmail === "string" && body.contactEmail.length > 0
      ? body.contactEmail.trim()
      : null;
  if (contactEmail && !isValidEmail(contactEmail)) {
    const { status, body: err } = fail(400, "bad_request", "Invalid contactEmail");
    return c.json(err, status);
  }

  // Optional auth: a valid token links the feedback to the user; an absent
  // or invalid token still accepts the feedback anonymously.
  let userId: string | null = null;
  const token = bearerToken(c.req.header("Authorization"));
  if (token) {
    const row = await db.orm.public.AuthToken
      .where((t) => t.tokenHash.eq(sha256Hex(token)))
      .first();
    if (row && !row.revokedAt) userId = row.userId;
  }

  const created = await db.orm.public.Feedback.create({
    userId,
    app,
    category,
    message,
    contactEmail,
  });
  return c.json({ id: created.id, status: "new" }, 201);
});

// ---------------------------------------------------------------------------
// Config: GET /v1/config
// ---------------------------------------------------------------------------

app.get("/v1/config", async (c) => {
  const appParam = c.req.query("app");
  const scope =
    appParam && (CONFIG_SCOPES as readonly string[]).includes(appParam) ? appParam : "global";
  const merged: Record<string, unknown> = {
    ...DEFAULT_CONFIG.global,
    ...(scope !== "global" ? DEFAULT_CONFIG[scope] : {}),
  };
  const rows = await db.orm.public.AppConfig.select("key", "scope", "value").limit(200).all();
  for (const row of rows) {
    if (row.scope === "global" || row.scope === scope) {
      merged[row.key] = row.value;
    }
  }
  return c.json({ app: scope, config: merged });
});

// ---------------------------------------------------------------------------
// Versions: GET /v1/versions/:app
// ---------------------------------------------------------------------------

app.get("/v1/versions/:app", async (c) => {
  const appParam = c.req.param("app");
  if (!(SYNC_APPS as readonly string[]).includes(appParam)) {
    const { status, body } = fail(404, "not_found", "Unknown app");
    return c.json(body, status);
  }
  await seed();
  const row = await db.orm.public.AppVersion
    .where((v) => and(v.app.eq(appParam), v.platform.eq("ios")))
    .first();
  if (!row) {
    const { status, body } = fail(404, "not_found", "No version info for this app");
    return c.json(body, status);
  }
  const current = c.req.query("current");
  const updateRequired =
    current !== undefined && compareVersions(current, row.minSupportedVersion) < 0;
  return c.json({
    app: row.app,
    platform: row.platform,
    latestVersion: row.latestVersion,
    minSupportedVersion: row.minSupportedVersion,
    releaseNotes: row.releaseNotes,
    downloadUrl: row.downloadUrl || null,
    forceUpdate: row.forceUpdate,
    updateRequired,
    publishedAt: row.publishedAt.toISOString(),
  });
});

// ---------------------------------------------------------------------------

const rawPort = (process.env.PORT ?? "").trim();
const parsedPort = rawPort.length > 0 ? Number(rawPort) : Number.NaN;
const port =
  Number.isInteger(parsedPort) && parsedPort >= 0 && parsedPort <= 65535 ? parsedPort : 3000;
serve({ fetch: app.fetch, port });

console.log(`Server running at http://localhost:${port}`);
