# Plan: move state to Postgres and content to S3

**Status:** implemented and backfilled, 2026-12-23. Not yet exercised live:
new run, render, tweak and revert (they call paid APIs). Local `runs/`,
`decks/`, `brand/`, `feedback/` are kept as a fallback until those are confirmed.
**Goal:** stop keeping app state on the local disk. Structured state (runs, status,
ledger, campaigns, briefs, verdicts, tweak history, document and reference
metadata) goes to Postgres. Binary and large content (rendered frames, raw
renders, frame versions, uploaded documents, logos, look references, reference
libraries) goes to S3. The server must be able to restart, or run as more than
one instance, without losing anything.

Credentials are in `.env`: `DATABASE_URL` (postgresql), `DB_SCHEMA`,
`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_REGION` (ap-south-1),
`AWS_S3_BUCKET_NAME`.

---

## 1. Decisions

| # | Question | Decision |
|---|---|---|
| 1 | Postgres schema | `content_planner`, as set in `DB_SCHEMA` |
| 2 | S3 bucket | Dedicated to this app. No key prefix; keys start at the bucket root |
| 3 | Tenancy | None. All data is shared; only admins can sign in (`requireAdmin`), so no `tenant_id` columns and no per-tenant scoping |
| 4 | Env file | `.env` only. The npm scripts move from `--env-file=.env.local` to `--env-file=.env` |
| 5 | Image delivery | Route checks auth, then answers `302` to a short-lived presigned S3 URL |

### Implementation note (2026-12-23): simpler than sections 4–6 below

Built with less schema than first planned, to keep the moving parts few:

- **Postgres tables:** `runs`, `run_checkpoints` (every named JSON checkpoint:
  `status`, `lite-campaign`, legacy stage outputs), `ledger`, `tweaks`, `brands`
  (brief + feedback prose), `schema_migrations`. See
  [db/migrations/001_init.sql](../db/migrations/001_init.sql).
- **No index tables for S3 content** (`documents`, `brand_assets`,
  `brand_references`, `frames`, `frame_versions` were dropped). S3 listing by
  prefix is the index; keys mirror the old folders (`runs/…`, `documents/…`
  for decks, `brands/…` for brand).
- **Plain `pg`, no Drizzle.** SQL migrations in `db/migrations/`, applied by
  `npm run db:migrate` and automatically at server start
  ([instrumentation.ts](../instrumentation.ts)).
- **Shared API:** [src/run/store.ts](../src/run/store.ts) (runs, checkpoints,
  ledger, tweaks, run files), [src/db/brands.ts](../src/db/brands.ts),
  [src/storage/](../src/storage/) (blob store with `s3` and `local` drivers,
  key builder).

---

## 2. What is on disk today

Everything goes through `node:fs` with paths built from four constants in
[src/config.ts](../src/config.ts):

| Folder | Constant | Contents | Size now | Goes to |
|---|---|---|---|---|
| `runs/<runId>/` | `RUNS_DIR` | `status.json`, `lite-campaign.json`, `campaign.md`, `ledger.jsonl`, `tweaks.jsonl`, `source.txt`, `images/*.png`, `images/raw/*.png`, `images/raw/*.vN.png` | 344 MB, ~60 runs | JSON/JSONL/MD to Postgres; PNGs and `source.txt` to S3 |
| `decks/` | `DECKS_DIR` | client documents (`.pdf`, `.txt`, `.md`) and standing briefs (`<stem>.brief.md`) | 224 KB | document bytes to S3; metadata and brief text to Postgres |
| `brand/<stem>/` | `BRAND_DIR` | `logo.*`, `logo-light.*`, `look.*`, `*-source.png`, `references/*` | 22 MB | S3, with a metadata row per file |
| `feedback/<stem>.md` | `FEEDBACK_DIR` | verdicts, hand-editable prose read verbatim into the prompt | 40 KB | Postgres (text) |
| `house/` | — | art direction and modes (prompt material) | 27 KB | **stays in git**: it is code, not data |
| `fonts/` | — | typesetting fonts | — | **stays in git** |

Call sites that touch the disk (the full list to change):

- Run state: [src/run/store.ts](../src/run/store.ts) (`initRun`, `saveJson`,
  `loadJson`, `exists`, `saveBinary`, `saveText`, `record`, `readLedger`,
  `runCost`, `assertRenderBudget`), [src/lite/run.ts](../src/lite/run.ts)
  (`readStatus`, `writeStatus`, `markFailed`, `createRun`, `loadCampaign`,
  `renderedFrames`, `listRuns`, `summarise`)
- Frames: [src/lite/pipeline.ts](../src/lite/pipeline.ts) (`liteRender`, run scan
  near line 255), [src/lite/tweak.ts](../src/lite/tweak.ts) (version rename,
  `tweaks.jsonl`, `revertFrame`), [src/lite/recompose.ts](../src/lite/recompose.ts)
- Library: [src/lite/documents.ts](../src/lite/documents.ts),
  [src/lite/brief.ts](../src/lite/brief.ts),
  [src/lite/references.ts](../src/lite/references.ts),
  [src/lite/lockup.ts](../src/lite/lockup.ts) (`loadBrandAssets`),
  [src/lite/verdicts.ts](../src/lite/verdicts.ts),
  [src/lite/extract.ts](../src/lite/extract.ts) (reads a document by path)
- Routes that read files directly:
  [app/api/runs/[id]/images/[file]/route.ts](../app/api/runs/[id]/images/[file]/route.ts),
  [app/api/runs/[id]/campaign/route.ts](../app/api/runs/[id]/campaign/route.ts)
- Legacy full pipeline and CLI: `src/stages/*`, `scripts/*`. Out of scope for
  this migration (see section 10); they keep working on the local driver.

---

## 3. Libraries and env

Add:

- `pg` (node-postgres) with a single shared `Pool`.
- `drizzle-orm` + `drizzle-kit` for typed queries and SQL migration files
  checked into `drizzle/`. Small, no codegen step at runtime, works with `pg`.
  (Plain `pg` with hand-written SQL is an acceptable alternative.)
- `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner`.

Env vars (add the new ones to `.env.example` with no values):

```
DATABASE_URL=
DB_SCHEMA=content_planner
DB_POOL_MAX=10
AWS_ACCESS_KEY_ID=
AWS_SECRET_ACCESS_KEY=
AWS_REGION=ap-south-1
AWS_S3_BUCKET_NAME=
# Seconds a presigned image URL stays valid
S3_URL_TTL_SECONDS=300
# "s3" in any deployed server; "local" keeps the current folders, for CLI and offline work
STORAGE_DRIVER=s3
```

- Read and validate all of them once, with zod, in a new `src/env.ts`, and fail
  at boot (from `instrumentation.ts`) with a clear message when one is missing.
- Change every `--env-file=.env.local` in `package.json` to `--env-file=.env`,
  and the "Copy to .env.local" line in `.env.example` to "Copy to .env". The
  `assertRenderBudget` error message mentions `.env.local` too; update it.

---

## 4. Data model (Postgres)

All tables in schema `content_planner` (set as `search_path` on every pool
connection). Times are `timestamptz`. Money is `numeric(12,6)` USD, as the
ledger already keeps dollars.

`content_planner` may already hold other tables. Phase 0 lists them; if any
name below is taken, prefix ours with `ocg_`. `references` is a reserved word in
SQL, so that table is named `brand_references`.

```
brands
  stem             text pk                     -- the existing client key, e.g. "axiona"
  brief_md         text                        -- was decks/<stem>.brief.md
  brief_updated_at timestamptz
  brief_updated_by text                        -- user id from admit()
  feedback_md      text                        -- was feedback/<stem>.md, still prose
  created_at, updated_at

documents                                      -- was decks/<name>
  id             uuid pk
  stem           text        not null
  name           text        not null unique   -- safeDocName() output
  kind           text        not null          -- pdf | txt | md
  s3_key         text        not null
  bytes          bigint, sha256 text
  uploaded_by    text, created_at

brand_assets                                   -- logo, logo-light, look, *-source
  stem           text        not null
  role           text        not null          -- logo | logo_light | look | look_source | other
  s3_key, content_type, bytes, created_at
  primary key (stem, role)

brand_references                               -- was brand/<stem>/references/*
  id uuid pk
  stem           text        not null
  name           text        not null          -- safeImageName() output
  s3_key, content_type, bytes, created_at, created_by
  unique (stem, name)

runs                                           -- was status.json + lite-campaign.json + campaign.md
  id             text pk                       -- keep the current runId format
  stem           text        not null
  created_by     text
  request        jsonb       not null          -- RunRequest
  phase          text        not null
  detail         text
  error          text
  budget_note    text
  notes          jsonb       not null default '[]'
  campaign       jsonb                         -- LiteCampaign
  campaign_md    text
  source_s3_key  text                          -- source.txt can be large; keep in S3
  started_at, updated_at
  index (started_at desc)

frames                                         -- one row per rendered frame
  run_id          text references runs(id) on delete cascade
  slug            text
  version         int not null default 1
  composed_s3_key text                         -- images/<slug>.png
  raw_s3_key      text                         -- images/raw/<slug>.png
  updated_at
  primary key (run_id, slug)

frame_versions                                 -- was images/raw/<slug>.vN.png
  run_id, slug, version int
  raw_s3_key, created_at
  primary key (run_id, slug, version)

tweaks                                         -- was tweaks.jsonl
  id bigserial pk, run_id, slug
  entry          jsonb not null                -- TweakRecord as today
  at             timestamptz

ledger                                         -- was ledger.jsonl
  id bigserial pk, run_id
  at, stage
  kind           text not null                 -- claude | image | note
  model          text
  cost_usd       numeric(12,6) not null
  detail         text
  tokens         jsonb
  index (run_id, kind)
```

Notes on the model:

- `feedback_md` stays one prose field, not structured rows. The prompt reads it
  verbatim and people edit it by hand; `mark()` keeps appending the same
  markdown it appends today, inside a transaction (`SELECT ... FOR UPDATE`).
- `campaign` and `request` stay `jsonb` and are still parsed through their zod
  schemas on read, so `loadJson`'s "fail loudly on a bad checkpoint" property
  survives.
- `assertRenderBudget` becomes
  `SELECT count(*) FROM ledger WHERE run_id=$1 AND kind='image'`, run inside
  the same transaction as the render's ledger insert with
  `pg_advisory_xact_lock(hashtext(run_id))`, so two concurrent renders cannot
  both pass the cap.
- `listRuns` becomes one indexed query instead of a directory scan that opens
  every `status.json`.
- `created_by` / `uploaded_by` are kept for audit (who did what), not for access
  control.

---

## 5. S3 layout

Keys start at the bucket root:

```
documents/{name}
brands/{stem}/{role}.{ext}
brands/{stem}/references/{name}
brands/{stem}/references/.thumbs/{name}.webp
runs/{runId}/source.txt
runs/{runId}/images/{slug}.png
runs/{runId}/images/raw/{slug}.png
runs/{runId}/images/raw/{slug}.v{n}.png
```

- Keys are built only by one module (`src/storage/keys.ts`) from
  already-validated parts (`isRunId`, `safeDocName`, `safeImageName`, slug
  regex), the same way paths are built from validated parts today. No user
  string reaches a key unchecked.
- Bucket settings: block all public access, default encryption (SSE-S3) on,
  versioning on (cheap insurance against a bad overwrite). Presigned URLs work
  with public access blocked.
- IAM policy for the app key: `s3:GetObject`, `s3:PutObject`, `s3:DeleteObject`
  on `arn:aws:s3:::<bucket>/*`, and `s3:ListBucket` on `arn:aws:s3:::<bucket>`.
  Nothing else.
- Upload frames with `Content-Type: image/png` and
  `Cache-Control: private, max-age=31536000, immutable`: a given key never
  changes content, because a tweak writes a new version key.
- Frame "rename to .vN" in `tweakFrame` becomes `CopyObject` to the version
  key, then `PutObject` of the new raw, then the DB update. Revert is the
  reverse. S3 has no rename; the DB row is the source of truth for which key is
  current.

### Image delivery

`GET /api/runs/[id]/images/[file]`:

1. `admit(request)`; not an admin, the usual 401/403.
2. Validate `id` with `isRunId` and `file` with the existing filename check.
3. Look up the frame row; missing, 404.
4. `getSignedUrl(GetObjectCommand, { expiresIn: S3_URL_TTL_SECONDS })`.
5. Answer `302` with `Location: <presigned url>` and
   `Cache-Control: private, max-age=<TTL - 30>`, so the browser reuses the
   redirect while the URL is still valid instead of asking again on every view.

The `<img src>` in [app/runs/[id]/RunView.tsx](../app/runs/[id]/RunView.tsx)
stays pointed at our route; the browser follows the redirect. Same pattern for
reference thumbnails (`/api/references/thumb`) and document downloads.

---

## 6. Code structure

Two new modules; the existing ones are changed to call them instead of
`node:fs`.

```
src/env.ts                 zod-validated env, imported everywhere
src/db/client.ts           Pool + drizzle instance, search_path = DB_SCHEMA
src/db/schema.ts           table definitions (section 4)
src/db/repo/runs.ts        createRun, getRun, patchStatus, listRuns, setCampaign, setCampaignMd
src/db/repo/ledger.ts      record, readLedger, runCost, withRenderBudget(runId, fn)
src/db/repo/frames.ts      upsertFrame, listFrames, pushVersion, popVersion
src/db/repo/tweaks.ts      appendTweak, listTweaks
src/db/repo/brands.ts      getBrief, setBrief, getFeedback, appendVerdict
src/db/repo/library.ts     documents, brand_references, brand_assets
src/storage/blob.ts        interface BlobStore { put, get, head, list, copy, delete, presignGet }
src/storage/s3.ts          S3 driver
src/storage/local.ts       disk driver over the existing folders (for CLI, offline dev)
src/storage/keys.ts        the only place keys are built
drizzle/                   generated SQL migrations, committed
scripts/storage-check.ts   connects to DB and S3, round-trips one row and one object
scripts/backfill.ts        moves existing local data in (section 9)
```

Rules for the refactor:

- Functions that take a file path and read it (`extractText`,
  `loadBrandAssets`, `s1-ingest`, `pdf-to-img` in `s3-reference-kit`) change to
  take a `Buffer`. Where a library insists on a path, write to `os.tmpdir()` and
  delete in `finally`.
- Keep the public function names in `src/lite/*` and `src/run/store.ts` where
  possible, so route handlers change little. `store.ts` becomes a thin facade
  over the repos and the blob store.
- `local` driver presigning returns our own route URL, so the UI behaves the
  same in both modes.

---

## 7. Phases

Each phase ends with `npm run typecheck`, a manual run in the browser (new run,
render, tweak, revert, mark, upload a document, add a reference), and a commit.

**Phase 0: prep (half a day)**
- List existing tables in `content_planner`; settle table names (section 4).
- Confirm the DB user can `CREATE TABLE` in `content_planner`.
- Apply the IAM policy and bucket settings (section 5).
- Add dependencies, `src/env.ts`, env validation at boot, `.env.example` keys.
- Switch npm scripts to `--env-file=.env`.
- `scripts/storage-check.ts` passes against the real DB and bucket.

**Phase 1: infrastructure (1 day)**
- `src/db/*` with schema and first migration; `npm run db:migrate` script.
- `src/storage/*` with both drivers and `keys.ts`.
- `STORAGE_DRIVER=local` must behave exactly like today.

**Phase 2: run state to Postgres (1–2 days)**
- `runs`, `ledger`: `createRun`, `readStatus`/`writeStatus`, `markFailed`,
  `record`, `readLedger`, `runCost`, `assertRenderBudget` (with the advisory
  lock), `loadCampaign`, `listRuns`, `summarise`, campaign markdown.
- Routes: `app/api/runs/route.ts`, `app/api/runs/[id]/route.ts`,
  `app/api/runs/[id]/campaign/route.ts`.
- Startup sweep: runs still in a working phase with `updated_at` older than N
  minutes are marked failed ("server restarted mid-run"). Today a crash leaves a
  run looking busy forever; with a DB this is one `UPDATE`.

**Phase 3: frames to S3 (1–2 days)**
- `liteRender`, `renderedFrames`, `tweakFrame`, `revertFrame`, `listTweaks`,
  `recompose`, `findFrame`.
- `app/api/runs/[id]/images/[file]/route.ts`: presigned redirect (section 5).
- Render, tweak and revert work end to end on S3.

**Phase 4: library (1–2 days)**
- Documents (`listDocuments`, `saveUpload`, `resolveDocument`), briefs, brand
  assets, references (`listReferences`, `saveReference`, `resolveReferences`,
  `referenceThumb`, `hasStandingLook`, `hasStandingCast`), verdicts (`mark`,
  `loadVerdicts`).
- Routes: `app/api/brief`, `app/api/references`, `app/api/references/thumb`,
  `app/api/runs/[id]/mark`.
- `referenceThumb` writes the thumbnail once to `.thumbs/` in S3 and redirects
  to it afterwards, instead of resizing on every request.

**Phase 5: backfill and cutover (1 day)**
- Run `scripts/backfill.ts` (section 9) with `--dry-run`, then for real.
- Set `STORAGE_DRIVER=s3`, restart, verify old runs open, images load, and new
  runs write nothing under `runs/`, `decks/`, `brand/`, `feedback/`.
- Keep the local folders for two weeks as a fallback, then archive them out of
  the working tree.

**Phase 6: cleanup (half a day)**
- Remove `fs` code from `src/lite/*` that only the local driver needs.
- Update [docs/PLAN.md](PLAN.md) and the run-store comment in `store.ts`
  ("the filesystem *is* the state machine" stops being true).

Rough total: 6–8 working days.

---

## 8. Brand feedback editing

Today people edit `feedback/<stem>.md` in an editor. Once it lives in
`brands.feedback_md`, that stops working. Add a plain textarea on the brand
(GET/PUT `/api/brands/[stem]/feedback`, admin only), or at minimum an
export/import script. Phase 4.

---

## 9. Backfill script

`node --env-file=.env --experimental-strip-types scripts/backfill.ts [--dry-run]`

- Walks `runs/`, `decks/`, `brand/`, `feedback/`; skips `_fixture`, `_smoke`,
  `_probes`, `_*.log`, `*.bak.json`.
- Per run: insert `runs` row from `status.json` + `lite-campaign.json` +
  `campaign.md`; insert `ledger` lines; insert `tweaks` lines; upload PNGs and
  `source.txt`; insert `frames` and `frame_versions`.
- Per brand: `brands` row with brief and feedback text; upload assets and
  references with their rows. Per document: upload and insert.
- Idempotent: `INSERT ... ON CONFLICT DO NOTHING`, and `HeadObject` before
  upload (compare size). Safe to re-run after a failure.
- Validates every JSON through its zod schema; a run that fails validation is
  reported and skipped, not half-imported.
- Prints a summary: runs, objects, bytes, skipped with reasons.
- `--dry-run` uploads and writes nothing.

---

## 10. Out of scope

- The legacy full pipeline (`src/stages/*`) and CLI scripts (`scripts/*`). They
  keep using the local driver. Port later if they are still used.
- Moving long renders to a job queue. Runs still execute in the Next process
  after the route answers. The DB makes a queue possible later
  (`PROMETRIX_WORKERS` is already in `.env`), but that is a separate change.
- CDN in front of S3.

---

## 11. Risks

| Risk | Mitigation |
|---|---|
| Table name clashes in `content_planner` | Check in phase 0; prefix with `ocg_` if needed |
| Concurrent renders both pass the render cap | Advisory lock + count inside one transaction |
| Tweak half-applied (S3 copy done, DB not updated) | Write S3 first, DB last; the DB row decides the current key; orphaned objects are harmless and can be swept |
| Presigned URL shared outside the app | Short TTL (5 minutes); bucket stays private |
| Slower image loads than local disk | Browser caches the redirect for the TTL; objects are immutable and cached long |
| Secrets in `.env` | Already gitignored; never log `DATABASE_URL` or AWS keys; rotate the AWS key if it was ever shared |

---

## 12. Done when

- A fresh clone with only `.env` set (no `runs/`, `decks/`, `brand/`,
  `feedback/` folders) can list old runs, open them, see their images, start a
  new run, render, tweak, revert, mark, upload a document and add a reference.
- Images in the browser load from presigned S3 URLs (visible in the network
  tab as a 302 from our route), and a copied URL stops working after the TTL.
- Restarting the server mid-run leaves that run marked failed, not stuck.
- `npm run typecheck` passes; `scripts/storage-check.ts` passes.
