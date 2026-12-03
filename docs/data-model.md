# Data model

Source of truth: [prisma/schema.prisma](../prisma/schema.prisma). This page explains the shape and
the rules the database enforces. Tables and columns are snake_case in Postgres (`share_events`,
`go_live_at`); code uses camelCase.

## Entity relationships

```mermaid
erDiagram
    Campaign ||--o{ Mobilisation : "groups (optional)"
    Mobilisation ||--|{ Variant : "has 1+ (exactly one default)"
    Variant ||--o{ MediaItem : "ordered list"
    MediaItem }o--|| Asset : "points to"
    Mobilisation ||--o{ ApprovalComment : "review notes"
    Admin ||--o{ RoleAssignment : "roles + scope"
    Admin |o--o{ Mobilisation : "created / approved"
    Admin |o--o{ Asset : "uploaded"
    Admin ||--o{ ApprovalComment : "wrote"
    Admin |o--o{ AuditLog : "did (null = system)"
    Region |o--o{ Region : "parent field / nation"

    Campaign {
        string id PK
        string slug UK
        string[] previousSlugs
        string name
        datetime eventStartsAt
        datetime eventEndsAt
        string defaultCtaLabel
        string defaultCtaUrl
        string[] defaultHashtags
        enum status "active | archived"
    }
    Mobilisation {
        string id PK
        string campaignId FK "null = standalone"
        string slug UK
        string title
        enum status "draft..unpublished"
        datetime goLiveAt "UTC"
        datetime endsAt "UTC, null = open-ended"
        int priority
        int shareWindowMinutes "null = setting"
        string goLiveJobId "QStash"
        string endJobId "QStash"
    }
    Variant {
        string id PK
        string mobilisationId FK
        string locale "e.g. en"
        string regionCode "null = global"
        bool isDefault
        string caption
        string[] hashtags
        string ctaLabel "null = campaign default"
        string ctaUrl "null = campaign default"
        string altText
    }
    MediaItem {
        string id PK
        string variantId FK
        enum type "image | video | text"
        int position
        string assetId FK
    }
    Asset {
        string id PK
        string originalKey UK "unguessable"
        string mimeType
        int width
        int height
        int bytes
        json renditions "name -> url, format, size"
    }
    Platform {
        string id PK
        string key UK "whatsapp, facebook, ..."
        string label
        bool enabled
        int position
        json methods "ordered share methods"
        string hintKey
    }
    Admin {
        string id PK
        string email UK
        string name
        enum status "invited | active | deactivated"
        datetime lastLoginAt
    }
    RoleAssignment {
        string id PK
        string adminId FK
        enum role "super_admin | editor | approver | analyst"
        enum scopeType "global | region | campaign"
        string scopeId "null for global"
    }
    Region {
        string id PK
        string code UK "ISO country or field code"
        string name
        string parentId FK
    }
    ApprovalComment {
        string id PK
        string mobilisationId FK
        string adminId FK
        string body
    }
    AuditLog {
        string id PK
        string adminId FK "null = system"
        string action
        string entityType
        string entityId
        json before
        json after
        string ip
    }
    Setting {
        string key PK
        json value
    }
    ShareEvent {
        string id PK
        string mobilisationId "no FK"
        string variantId
        string platformKey
        string method
        enum outcome "started | fallback | failed"
        char2 countryCode
        enum deviceType
        string anonDeviceId
    }
    VisitEvent {
        string id PK
        string mobilisationId "no FK, null = state none"
        enum state "live | upcoming | past | none"
        char2 countryCode
        enum deviceType
        string referrer "domain only"
        bool inAppBrowser
        string anonDeviceId
    }
```

## Rules the database enforces

| Rule                                                                   | How                                                                                                                                                                                                                                    |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Campaign and mobilisation slugs are unique                             | Unique indexes on `slug`                                                                                                                                                                                                               |
| Exactly **one** default variant per mobilisation                       | Partial unique index `variants_one_default_per_mobilisation` on `(mobilisation_id) WHERE is_default` stops a second default; the service layer (`src/server/mobilisations/variant-rules.ts`) stops zero defaults                       |
| One variant per (mobilisation, locale, region)                         | Two partial unique indexes: one where `region_code IS NOT NULL`, one on `(mobilisation_id, locale)` where `region_code IS NULL`. A plain unique index would allow duplicate global variants, because Postgres treats NULLs as distinct |
| One role assignment per (admin, role, scope)                           | Same two-partial-index pattern on `scope_id`                                                                                                                                                                                           |
| Media items in a variant have distinct positions                       | Unique `(variant_id, position)`                                                                                                                                                                                                        |
| A campaign with mobilisations can't be deleted                         | `ON DELETE RESTRICT` (campaigns are archived, not deleted)                                                                                                                                                                             |
| An asset in use can't be deleted                                       | `ON DELETE RESTRICT` from `media_items`                                                                                                                                                                                                |
| Deleting a mobilisation removes its variants, media items and comments | `ON DELETE CASCADE`                                                                                                                                                                                                                    |

Partial indexes use Prisma's `partialIndexes` preview feature, so they live in the schema and
future migrations won't try to drop them.

**Gotcha for repo code:** Prisma exposes these partial indexes as `findUnique`/`upsert` keys
(e.g. `variant.findUnique({ where: { mobilisationId } })`). They are not real unique keys, so
such a query returns an arbitrary row. On `Variant` and `RoleAssignment`, always use `findFirst`
with explicit filters (`isDefault`, `regionCode`, `scopeId`).

## Design notes

- **IDs** are UUIDv7 strings generated by Prisma: time-ordered, so `ORDER BY id` follows
  creation order and suits cursor pagination. Raw SQL inserts must supply their own id.
- **Times** are `timestamptz(3)`, stored in UTC.
- **JSON columns** have TypeScript/Zod shapes: `Asset.renditions` in
  `src/server/media/renditions.ts`, `Platform.methods` in `src/server/platforms/share-methods.ts`.
- **Admin** is also Better Auth's user table. Module 2 adds Better Auth's `session`, `account`,
  `verification` and two-factor tables; the password hash and TOTP secret live there.
- **Event tables** (`share_events`, `visit_events`) are append-only, have no foreign keys (fast
  bulk inserts; ids are validated before insert in Module 9), and store no IP addresses, names,
  emails or full user agents. Monthly partitioning is a later optimisation (raw SQL migration),
  not needed at Phase 1 volumes.
- **Nullable `goLiveAt`**: a draft may not have a time yet; submit requires one (Module 5).
- **Nullable `createdById`**: null means the row was created by the system or the seed.
