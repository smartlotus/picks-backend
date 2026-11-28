# Picks iOS data models — what the backend syncs

Inspected 2026-11-28 from the public repos at the `main` heads then current
(`pickbank-ios` 8b13930, `pickplan-ios` 3201ff9, `pickup-ios` 2e8cfe6 — see the
repo commit SHAs in the clone under `/tmp/picks-inspect`, since the repos keep
moving). All three apps are **local-first**: data lives in on-device JSON
stores, with local encrypted backup files. There is no server model in any
of the three repos, so the backend stores each iOS record verbatim as JSON
in `SyncRecord.data` (see `src/prisma/contract.prisma`). The collection
names below are the `collection` values the sync API accepts.

## PickBank — `smartlotus/pickbank-ios`

Source: `Sources/PickBankCore/Models/LedgerModels.swift`,
`Sources/PickBankCore/Models/BackupModels.swift`.
Currency is **¥ (CNY), integer cents** (`¥35.00 == 3500`).

| Collection | iOS type | Fields |
|---|---|---|
| `transactions` | `TransactionRecord` | `id` (UUID string), `amountCents: Int64` (stored `abs()`), `type: TransactionType` 0=expense / 1=income / 2=transfer, `categoryId: String?`, `categoryNameSnapshot: String` (default `"未分类"`, stamped at write so history survives category deletion), `walletId: String?`, `note: String?`, `rawInput: String?`, `tagIds: [String]`, `isDemo: Bool`, `createdAt/updatedAt: Int64` (epoch ms, `PickBankClock.nowMs()`) |
| `categories` | `CategoryRecord` | `id`, `name`, `icon`, `type: CategoryKind` 0=expense / 1=income, `sortOrder: Int`, `isDefault`, `isArchived`, `colorHex: String?`, `createdAt/updatedAt: Int64` ms |
| `wallets` | `WalletAccount` | `id`, `name`, `icon`, `initialBalanceCents: Int64`, `isDefault`, `sortOrder` (no timestamps) |
| `tags` | `TagRecord` | `id`, `name`, `colorHex: String?` (no timestamps) |
| `budgets` | `BudgetRecord` | `id`, `amountCents`, `periodType: BudgetPeriodType` DAILY/WEEKLY/MONTHLY/YEARLY/CUSTOM/NEXT_DAY/NEXT_WEEK/NEXT_MONTH, `customDays: Int`, `timeKey: String`, `startMs/endMs: Int64?`, `categoryId: String?` |
| `categoryLimits` | `CategoryMonthlyLimitRecord` | `id` == `categoryId`, `monthlyLimitCents: Int64`, `createdAt/updatedAt: Int64` ms |
| `recurringRules` | `RecurringRuleRecord` | `id`, `amountCents`, `type: TransactionType`, `categoryId?`, `walletId?`, `note?`, `period: RecurringPeriod` DAILY/WEEKLY/MONTHLY/YEARLY, `nextRunAt: Int64` ms, `isActive`, `createdAt/updatedAt: Int64` ms |
| `preferences` | `AppPreferences` (`ThemeModels.swift`) + `PetStateBundle` (`PetModels.swift`) | Local settings and the pet companion state. The local backup snapshot (`PickBankLedgerSnapshot`) carries both alongside the collections above, so they sync as two single-record collections (`preferences`, `petState`). Their inner fields were not enumerated field-by-field here — treat them as opaque JSON. |
| `petState` | `PetStateBundle` | See `preferences` row. |

Local backup formats (for reference, not synced as files):
`pickbank-archive-v2` (schemaVersion 2, `PickBankArchiveV2`, SHA-256 checksummed
`PickBankLedgerSnapshot`) and `pickbank-encrypted-backup`
(`PickBankEncryptedBackup`, KDF + IV + ciphertext envelope). **Do not sync
encrypted-backup envelopes as sync records** — they are whole-database
blobs; per-record sync replaces them.

## PickPlan — `smartlotus/pickplan-ios`

Source: `Sources/PickPlanCore/Models/TodoItem.swift`,
`Sources/PickPlanCore/Models/BackupModels.swift`.
Dates are ISO 8601 strings in JSON, with snake_case keys
(`reminder_time`, `created_at`, `updated_at`, `completed_at`,
`is_completed`, `focus_minutes_logged`); the decoder also accepts camelCase.

| Collection | iOS type | Fields |
|---|---|---|
| `todos` | `TodoItem` | `id` (UUID string), `title`, `notes` (default `""`), `subtasks: [SubtaskItem]` (`id`, `title`, `isCompleted`), `tag: TodoTag` work/life/study/idea/none, `priority: TodoPriority` low/normal/high, `reminderTime: Date?`, `deadline: Date?`, `createdAt/updatedAt: Date`, `completedAt: Date?`, `isCompleted: Bool`, `focusMinutesLogged: Int`. `effectiveScheduleDate` = `reminderTime ?? deadline` (computed, not stored). Compatible with the Android PickPlan v1 JSON format. |
| `preferences` | `AppPreferencesRecord` | `languageCode` (default `"zh"`), `backupPolicy: BackupPolicy`, `hapticsEnabled` (default `true`), `lastBackupAt: Date?`, `hasPendingChangesForBackup: Bool` |
| `chatHistory` | `ChatHistoryEntry` | `id`, `text` (+ parsed todos — exact remaining fields not enumerated here; treat as opaque JSON) |

**Never sync: `aiSettings` (`AISettingsRecord`)** — it contains
`providerName` (default `"DeepSeek"`), `baseUrl`
(default `https://api.deepseek.com/v1`), `modelName` (default
`deepseek-chat`) and **`apiKey: String?` — the user's AI provider key**.
The backend allowlist deliberately excludes this collection. If the iOS
client ever needs server-side AI, it must use a backend-issued credential,
never the user's key.

Local backup: `pickplan-backup`, schemaVersion 2, `PickPlanBackupEnvelope`
(checksummed `PickPlanBackupPayload`: `todos`, `aiSettings`, `preferences`,
optional `chatHistory`).

## Pickup — `smartlotus/pickup-ios`

Source: `Sources/PickupCore/Models/CapsuleEntry.swift`,
`Comment.swift`, `MediaAttachment.swift`, `AiEntry.swift`,
`Services/PickupRepository.swift`. The journal entry **is** `CapsuleEntry`
— there is no separate `JournalEntry` type.

| Collection | iOS type | Fields |
|---|---|---|
| `entries` | `CapsuleEntry` | `id` (lowercased UUID string), `content: String`, `timestamp: Date`, `songInfo: String?`, `media: [MediaAttachment]`, `comments: [Comment]`, `mood: String?`, `weather: String?`, `tags: [String]`, `isPinned: Bool`, `updatedAt: Date?`. `imagePaths` / `videoPaths` are computed from `media`. |
| `aiEntries` | `AiEntry` | `id` (lowercased UUID), `question`, `answer`, `type: AiEntryType` recall/summary, `timestamp: Date`, `contextStart/contextEnd: Date?`, `comments: [Comment]` |
| `preferences` | `AppPreferences` (`DataVaultModels.swift`) | Local settings (theme, language, backup settings). Inner fields not enumerated here — opaque JSON. |

Embedded types (stored inside entries, not synced as their own collections):

- `MediaAttachment`: `id`, `type` image/video/motionPhoto/sketch,
  `mediaId` (local file id — **the media bytes live in on-device files,
  referenced by `mediaId`; this backend syncs metadata only, no media
  bytes**), `motionVideoMediaId?`, `legacySource?`, `mimeType`,
  `byteSize: Int64`. Sketch maps to `image` in the portable v2 schema.
- `Comment`: `text`, `timestamp`. **Its `id` is derived**
  (`"<timestamp>-<text.hashValue>"`) — it is not a stable UUID, so comments
  must sync embedded inside their entry, never as standalone records.

## Sync design consequences

1. **Generic records, not per-model tables.** iOS models evolve in Swift;
   the backend stores them verbatim in `SyncRecord.data` (jsonb) keyed by
   `(userId, app, collection, recordId)`, so adding a field needs no backend
   deploy. Validation is deliberately shallow (collection allowlist,
   `recordId`, `version`, 64 KB/record) — the iOS client owns schema
   validation of its own models.
2. **IDs are client UUID strings** in all three apps; `recordId` is that id.
3. **Timestamps differ per app**: PickBank uses epoch-ms integers,
   PickPlan/Pickup use ISO 8601 dates. Both are preserved inside `data`;
   the sync protocol's own `version`/`updatedAt` (server-side) is what
   conflict resolution uses.
4. **No media bytes.** Pickup photos/videos stay on-device. A future
   media upload would need object storage (not on the Prisma Free tier)
   and is out of scope.
5. **No API keys, no encrypted whole-database blobs.** See the PickPlan
   `aiSettings` note and the PickBank encrypted-backup note above.

## Not confirmed from the repos

- PickBank `AppPreferences` / `PetStateBundle` inner fields (opaque JSON
  in sync; enumerate before building any server-side logic on them).
- PickPlan `ChatHistoryEntry` fields beyond `id`/`text`, and
  `BackupPolicy` fields (opaque JSON in sync).
- Pickup `AppPreferences` inner fields (opaque JSON in sync).
- Current App Store release state: the repo `MARKETING_VERSION`s are
  PickBank 2.0.0, PickPlan 2.0.0, Pickup 1.0.0 — whether those versions
  are actually shipped is not verifiable from the repos.
- Whether the three apps share one Apple ID / user identity — the backend
  treats one sync token as one user across all three apps by design, and
  iOS should register once per device and reuse the token.
