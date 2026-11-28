import { db } from "./db.ts";

// App versions shipped in the iOS repos (MARKETING_VERSION in the
// .xcodeproj files, checked 2026-11-28): PickBank 2.0.0, PickPlan 2.0.0,
// Pickup 1.0.0. These are the starting rows; edit them in the console or
// via a migration afterwards — this seed only inserts, never overwrites.
const appVersions = [
  {
    app: "pickbank",
    platform: "ios",
    latestVersion: "2.0.0",
    minSupportedVersion: "2.0.0",
    releaseNotes: "PickBank 2.0.0",
    downloadUrl: "",
    forceUpdate: false,
  },
  {
    app: "pickplan",
    platform: "ios",
    latestVersion: "2.0.0",
    minSupportedVersion: "2.0.0",
    releaseNotes: "PickPlan 2.0.0",
    downloadUrl: "",
    forceUpdate: false,
  },
  {
    app: "pickup",
    platform: "ios",
    latestVersion: "1.0.0",
    minSupportedVersion: "1.0.0",
    releaseNotes: "Pickup 1.0.0",
    downloadUrl: "",
    forceUpdate: false,
  },
];

let pendingSeed: Promise<void> | undefined;

async function runSeed(): Promise<void> {
  for (const row of appVersions) {
    await db.orm.public.AppVersion.upsert({
      create: row,
      update: {},
      conflictOn: { app: row.app, platform: row.platform },
    });
  }
}

/** Idempotent: inserts the three AppVersion rows once, never overwrites. */
export function seed(): Promise<void> {
  pendingSeed ??= runSeed().catch((error: unknown) => {
    pendingSeed = undefined;
    throw error;
  });
  return pendingSeed;
}
