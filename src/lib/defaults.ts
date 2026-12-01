// Static defaults. AppConfig rows in the database override these by key;
// nothing here is written to the DB, so changing a default here is a code
// deploy, not a data migration.

export const SYNC_APPS = ["pickbank", "pickplan", "pickup"] as const;
export type SyncApp = (typeof SYNC_APPS)[number];

export const FEEDBACK_APPS = ["pickbank", "pickplan", "pickup", "website"] as const;
export const CONFIG_SCOPES = ["global", "pickbank", "pickplan", "pickup", "website"] as const;

/**
 * Collections each app may sync. Names match the iOS backup payloads
 * (docs/data-models.md). Deliberately NOT included:
 * - pickplan `aiSettings` — it holds the user's AI provider API key.
 *   Never sync API keys to this backend.
 * - media files (Pickup) — only entry metadata syncs; media bytes stay
 *   on-device (no object storage on the Free tier).
 */
export const SYNC_COLLECTIONS: Record<SyncApp, string[]> = {
  pickbank: [
    "transactions",
    "categories",
    "wallets",
    "tags",
    "budgets",
    "categoryLimits",
    "recurringRules",
    "preferences",
    "petState",
  ],
  pickplan: ["todos", "preferences", "chatHistory"],
  pickup: ["entries", "aiEntries", "preferences"],
};

export const MAX_PUSH_CHANGES = 200;
export const MAX_RECORD_BYTES = 64 * 1024;
export const MAX_BODY_BYTES = 1024 * 1024;

/** Config defaults, keyed by scope. DB rows with the same key win. */
export const DEFAULT_CONFIG: Record<string, Record<string, unknown>> = {
  global: {
    "support.email": "smartlotus@picks.ccwu.cc",
    "site.url": "https://picks.ccwu.cc/",
    "site.privacyUrl": "https://picks.ccwu.cc/privacy",
    "site.termsUrl": "https://picks.ccwu.cc/terms",
    "support.responseDays": 3,
  },
  pickbank: {
    "sync.enabled": true,
    "sync.maxRecordsPerPush": MAX_PUSH_CHANGES,
    "features.aiAdvisor": true,
  },
  pickplan: {
    "sync.enabled": true,
    "sync.maxRecordsPerPush": MAX_PUSH_CHANGES,
    "features.aiPlanBuilder": true,
  },
  pickup: {
    "sync.enabled": true,
    "sync.maxRecordsPerPush": MAX_PUSH_CHANGES,
    "features.aiHub": true,
  },
  website: {
    "banner.enabled": false,
    "banner.text": "",
    "show.downloadLinks": true,
  },
};

/** Compare "1.2.3" style versions. Returns -1, 0, 1. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((x) => Number.parseInt(x, 10) || 0);
  const pb = b.split(".").map((x) => Number.parseInt(x, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const da = pa[i] ?? 0;
    const dbb = pb[i] ?? 0;
    if (da < dbb) return -1;
    if (da > dbb) return 1;
  }
  return 0;
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}

export function isValidCollectionName(name: string): boolean {
  // Letters (either case — the allowlist itself uses camelCase names like
  // categoryLimits and chatHistory), digits and underscores only. This
  // still blocks injection-shaped names. v1.0 only allowed lowercase here,
  // which silently rejected every camelCase collection in the allowlist.
  return /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(name);
}
