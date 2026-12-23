/**
 * One-off backfill: copy the old on-disk state into Postgres and the content
 * into the blob store (S3).
 *
 *   npm run backfill -- [--dry-run] [--only-run <runId>]
 *
 * Idempotent: runs and checkpoints use ON CONFLICT DO NOTHING, ledger/tweak
 * rows are only inserted for a run that has none yet, brands only fill NULL
 * columns, and every upload is skipped when an object of the same size is
 * already there. Safe to re-run after a failure.
 *
 * --dry-run touches neither the database nor the bucket: it walks the folders
 * and prints what it would do.
 */

import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import type pg from "pg";
import { pool, query, tx } from "../src/db/client.ts";
import { blobStore } from "../src/storage/blob.ts";
import type { BlobStore } from "../src/storage/blob.ts";
import {
  brandKey,
  brandRootKey,
  contentTypeOf,
  documentKey,
  runKey,
} from "../src/storage/keys.ts";

// Same defaults as src/config.ts (not imported, so this script stays light).
const RUNS_DIR = process.env.RUNS_DIR ?? "runs";
const DECKS_DIR = process.env.DECKS_DIR ?? "decks";
const BRAND_DIR = process.env.BRAND_DIR ?? "brand";
const FEEDBACK_DIR = "feedback";

const RUN_ID = /^\d{8}-\d{6}-[a-z0-9][a-z0-9-]*$/;
const UPLOAD_CONCURRENCY = 8;

// ---------------------------------------------------------------- arguments

const argv = process.argv.slice(2);
const DRY = argv.includes("--dry-run");
const onlyIdx = argv.indexOf("--only-run");
const ONLY_RUN = onlyIdx >= 0 ? argv[onlyIdx + 1] : undefined;
if (onlyIdx >= 0 && (!ONLY_RUN || !RUN_ID.test(ONLY_RUN))) {
  console.error(`--only-run needs a run id like 20261203-102843-axiona-lite`);
  process.exit(2);
}

// ---------------------------------------------------------------- tallies

const stats = {
  runs: 0,
  runsNew: 0,
  checkpoints: 0,
  ledgerRows: 0,
  tweakRows: 0,
  brands: 0,
  objectsUploaded: 0,
  objectsSkipped: 0,
  bytesUploaded: 0,
  bytesSkipped: 0,
};
const skipped: { item: string; reason: string }[] = [];
const errors: { item: string; reason: string }[] = [];

function skip(item: string, reason: string): void {
  skipped.push({ item, reason });
}
function fail(item: string, err: unknown): void {
  errors.push({ item, reason: err instanceof Error ? err.message : String(err) });
}

// ---------------------------------------------------------------- helpers

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

/** Every file under dir, recursively, as forward-slash paths relative to dir. */
async function walk(dir: string, rel = ""): Promise<string[]> {
  const out: string[] = [];
  const entries = await readdir(path.join(dir, rel), { withFileTypes: true });
  for (const e of entries) {
    const r = rel === "" ? e.name : `${rel}/${e.name}`;
    if (e.isDirectory()) out.push(...(await walk(dir, r)));
    else if (e.isFile()) out.push(r);
  }
  return out.sort();
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

function toDate(v: unknown): Date | null {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** 20261203-102843-... -> the local-time Date it was named after. */
function dateFromRunId(id: string): Date {
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/.exec(id)!;
  const n = m.slice(1).map(Number) as [number, number, number, number, number, number];
  return new Date(n[0], n[1] - 1, n[2], n[3], n[4], n[5]);
}

/** "20261127-082208-vidya-lite" -> "vidya". */
function stemFromRunId(id: string): string {
  const parts = id.split("-").filter((p) => !/^\d+$/.test(p) && p !== "lite");
  return parts.join("-") || "unknown";
}

// ---------------------------------------------------------------- uploads

type Upload = { key: string; file: string; size: number };
const uploads: Upload[] = [];

function queueUpload(item: string, makeKey: () => string, file: string, size: number): void {
  let key: string;
  try {
    key = makeKey();
  } catch (err) {
    skip(item, err instanceof Error ? err.message : String(err));
    return;
  }
  uploads.push({ key, file, size });
}

async function runUploads(store: BlobStore | null): Promise<void> {
  if (DRY || !store) {
    for (const u of uploads) {
      stats.objectsUploaded++;
      stats.bytesUploaded += u.size;
    }
    return;
  }
  let next = 0;
  let done = 0;
  const total = uploads.length;
  async function worker(): Promise<void> {
    while (next < uploads.length) {
      const u = uploads[next++]!;
      try {
        const head = await store!.head(u.key);
        if (head && head.size === u.size) {
          stats.objectsSkipped++;
          stats.bytesSkipped += u.size;
        } else {
          const data = await readFile(u.file);
          await store!.put(u.key, data, { contentType: contentTypeOf(u.key) });
          stats.objectsUploaded++;
          stats.bytesUploaded += u.size;
        }
      } catch (err) {
        fail(`upload ${u.key}`, err);
      }
      done++;
      if (done % 50 === 0 || done === total) {
        console.log(`  uploads ${done}/${total}`);
      }
    }
  }
  await Promise.all(Array.from({ length: UPLOAD_CONCURRENCY }, worker));
}

// ---------------------------------------------------------------- runs

type LedgerRow = {
  at: Date | null;
  stage: string;
  kind: string;
  model: string;
  cost: number;
  detail: string;
  tokens: unknown;
};
type TweakRow = { slug: string; entry: unknown; at: Date | null };

async function readJsonl(file: string, item: string): Promise<unknown[]> {
  const text = await readFile(file, "utf8");
  const out: unknown[] = [];
  text.split(/\r?\n/).forEach((line, i) => {
    if (line.trim() === "") return;
    try {
      out.push(JSON.parse(line));
    } catch {
      skip(`${item}:${i + 1}`, "unparseable JSON line");
    }
  });
  return out;
}

async function backfillRun(runId: string): Promise<void> {
  const dir = path.join(RUNS_DIR, runId);
  const files = await walk(dir);

  const checkpoints: { name: string; data: unknown }[] = [];
  const ledger: LedgerRow[] = [];
  const tweaks: TweakRow[] = [];
  let bytes = 0;
  let objects = 0;

  for (const rel of files) {
    const abs = path.join(dir, rel);
    const item = `${RUNS_DIR}/${runId}/${rel}`;
    const topLevel = !rel.includes("/");

    if (topLevel && rel.endsWith(".json")) {
      if (rel.endsWith(".bak.json")) {
        skip(item, "backup file");
        continue;
      }
      try {
        checkpoints.push({
          name: rel.slice(0, -".json".length),
          data: JSON.parse(await readFile(abs, "utf8")),
        });
      } catch {
        skip(item, "unparseable JSON");
      }
      continue;
    }

    if (topLevel && rel === "ledger.jsonl") {
      for (const raw of await readJsonl(abs, item)) {
        const r = raw as Record<string, unknown>;
        const kind = String(r.kind ?? "");
        if (!["claude", "image", "note"].includes(kind) || typeof r.stage !== "string") {
          skip(item, `ledger line with kind "${kind}" / stage ${JSON.stringify(r.stage)}`);
          continue;
        }
        ledger.push({
          at: toDate(r.at),
          stage: r.stage,
          kind,
          model: typeof r.model === "string" ? r.model : "",
          cost: typeof r.costUsd === "number" && Number.isFinite(r.costUsd) ? r.costUsd : 0,
          detail: typeof r.detail === "string" ? r.detail : "",
          tokens: r.tokens ?? null,
        });
      }
      continue;
    }

    if (topLevel && rel === "tweaks.jsonl") {
      for (const raw of await readJsonl(abs, item)) {
        const r = raw as Record<string, unknown>;
        if (typeof r.slug !== "string") {
          skip(item, "tweak line without slug");
          continue;
        }
        tweaks.push({ slug: r.slug, entry: r, at: toDate(r.at) });
      }
      continue;
    }

    const size = (await stat(abs)).size;
    const before = uploads.length;
    queueUpload(item, () => runKey(runId, rel), abs, size);
    if (uploads.length > before) {
      bytes += size;
      objects++;
    }
  }

  // runs row
  const status = checkpoints.find((c) => c.name === "status")?.data as
    | Record<string, unknown>
    | undefined;
  const request = (status?.request ?? {}) as Record<string, unknown>;
  const stem =
    typeof request.stem === "string" && request.stem !== "" ? request.stem : stemFromRunId(runId);
  const phase = typeof status?.phase === "string" ? status.phase : null;
  const startedAt = toDate(status?.startedAt) ?? dateFromRunId(runId);
  const updatedAt = toDate(status?.updatedAt) ?? (await stat(dir)).mtime;

  stats.runs++;
  stats.checkpoints += checkpoints.length;

  let ledgerIns = 0;
  let tweakIns = 0;
  let isNew = false;

  if (!DRY) {
    await tx(async (c: pg.PoolClient) => {
      const r = await c.query(
        `INSERT INTO runs (id, stem, phase, created_by, started_at, updated_at)
         VALUES ($1, $2, $3, NULL, $4, $5) ON CONFLICT (id) DO NOTHING`,
        [runId, stem, phase, startedAt, updatedAt],
      );
      isNew = (r.rowCount ?? 0) > 0;
      for (const cp of checkpoints) {
        await c.query(
          `INSERT INTO run_checkpoints (run_id, name, data, updated_at)
           VALUES ($1, $2, $3::jsonb, $4) ON CONFLICT (run_id, name) DO NOTHING`,
          [runId, cp.name, JSON.stringify(cp.data), updatedAt],
        );
      }
      if (ledger.length > 0) {
        const n = await c.query<{ n: string }>(
          `SELECT count(*)::text AS n FROM ledger WHERE run_id = $1`,
          [runId],
        );
        if (n.rows[0]?.n === "0") {
          for (const l of ledger) {
            await c.query(
              `INSERT INTO ledger (run_id, at, stage, kind, model, cost_usd, detail, tokens)
               VALUES ($1, COALESCE($2, now()), $3, $4, $5, $6, $7, $8::jsonb)`,
              [runId, l.at, l.stage, l.kind, l.model, l.cost, l.detail,
                l.tokens == null ? null : JSON.stringify(l.tokens)],
            );
          }
          ledgerIns = ledger.length;
        }
      }
      if (tweaks.length > 0) {
        const n = await c.query<{ n: string }>(
          `SELECT count(*)::text AS n FROM tweaks WHERE run_id = $1`,
          [runId],
        );
        if (n.rows[0]?.n === "0") {
          for (const t of tweaks) {
            await c.query(
              `INSERT INTO tweaks (run_id, slug, entry, at)
               VALUES ($1, $2, $3::jsonb, COALESCE($4, now()))`,
              [runId, t.slug, JSON.stringify(t.entry), t.at],
            );
          }
          tweakIns = tweaks.length;
        }
      }
    });
  } else {
    isNew = true;
    ledgerIns = ledger.length;
    tweakIns = tweaks.length;
  }

  if (isNew) stats.runsNew++;
  stats.ledgerRows += ledgerIns;
  stats.tweakRows += tweakIns;

  console.log(
    `run ${runId}  stem=${stem} phase=${phase ?? "-"}  ` +
      `${checkpoints.length} checkpoints, ${ledgerIns}/${ledger.length} ledger, ` +
      `${tweakIns}/${tweaks.length} tweaks, ${objects} files (${fmtBytes(bytes)})` +
      (isNew ? "" : "  [run row existed]"),
  );
}

async function backfillRuns(): Promise<void> {
  if (!(await exists(RUNS_DIR))) {
    skip(RUNS_DIR, "folder missing");
    return;
  }
  const entries = await readdir(RUNS_DIR, { withFileTypes: true });
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (ONLY_RUN && e.name !== ONLY_RUN) continue;
    const item = `${RUNS_DIR}/${e.name}`;
    if (!e.isDirectory()) {
      if (!ONLY_RUN) skip(item, "loose file in runs/");
      continue;
    }
    if (!RUN_ID.test(e.name)) {
      if (!ONLY_RUN) skip(item, "not a run folder");
      continue;
    }
    try {
      await backfillRun(e.name);
    } catch (err) {
      fail(item, err);
    }
  }
  if (ONLY_RUN && stats.runs === 0 && errors.length === 0) {
    fail(`${RUNS_DIR}/${ONLY_RUN}`, new Error("run folder not found"));
  }
}

// ---------------------------------------------------------------- brands

type BrandText = {
  brief?: string;
  briefAt?: Date;
  feedback?: string;
};
const brandTexts = new Map<string, BrandText>();

function brand(stem: string): BrandText {
  let b = brandTexts.get(stem);
  if (!b) {
    b = {};
    brandTexts.set(stem, b);
  }
  return b;
}

async function backfillDecks(): Promise<void> {
  if (!(await exists(DECKS_DIR))) {
    skip(DECKS_DIR, "folder missing");
    return;
  }
  const entries = await readdir(DECKS_DIR, { withFileTypes: true });
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const item = `${DECKS_DIR}/${e.name}`;
    if (!e.isFile()) {
      skip(item, "not a file");
      continue;
    }
    const abs = path.join(DECKS_DIR, e.name);
    const st = await stat(abs);
    if (e.name.endsWith(".brief.md")) {
      const stem = e.name.slice(0, -".brief.md".length);
      const b = brand(stem);
      b.brief = await readFile(abs, "utf8");
      b.briefAt = st.mtime;
      continue;
    }
    queueUpload(item, () => documentKey(e.name), abs, st.size);
  }
}

async function backfillBrandFolder(): Promise<void> {
  if (!(await exists(BRAND_DIR))) {
    skip(BRAND_DIR, "folder missing");
    return;
  }
  const entries = await readdir(BRAND_DIR, { withFileTypes: true });
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const item = `${BRAND_DIR}/${e.name}`;
    const abs = path.join(BRAND_DIR, e.name);
    if (e.isFile()) {
      if (e.name === "README.md") continue;
      queueUpload(item, () => brandRootKey(e.name), abs, (await stat(abs)).size);
      continue;
    }
    if (!e.isDirectory()) continue;
    const stem = e.name;
    for (const rel of await walk(abs)) {
      const f = path.join(abs, rel);
      queueUpload(`${item}/${rel}`, () => brandKey(stem, rel), f, (await stat(f)).size);
    }
  }
}

async function backfillFeedback(): Promise<void> {
  if (!(await exists(FEEDBACK_DIR))) {
    skip(FEEDBACK_DIR, "folder missing");
    return;
  }
  const entries = await readdir(FEEDBACK_DIR, { withFileTypes: true });
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const item = `${FEEDBACK_DIR}/${e.name}`;
    if (!e.isFile() || !e.name.endsWith(".md")) {
      skip(item, "not a .md file");
      continue;
    }
    brand(e.name.slice(0, -".md".length)).feedback = await readFile(
      path.join(FEEDBACK_DIR, e.name),
      "utf8",
    );
  }
}

async function writeBrands(): Promise<void> {
  for (const [stem, b] of [...brandTexts].sort((x, y) => x[0].localeCompare(y[0]))) {
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(stem)) {
      skip(`brand ${stem}`, "not a valid brand stem");
      continue;
    }
    console.log(
      `brand ${stem}  brief=${b.brief != null ? `${b.brief.length} chars` : "-"} ` +
        `feedback=${b.feedback != null ? `${b.feedback.length} chars` : "-"}`,
    );
    if (!DRY) {
      try {
        await query(
          `INSERT INTO brands (stem, brief_md, brief_updated_at, feedback_md)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (stem) DO UPDATE SET
             brief_md = COALESCE(brands.brief_md, EXCLUDED.brief_md),
             brief_updated_at = CASE WHEN brands.brief_md IS NULL
                                     THEN EXCLUDED.brief_updated_at
                                     ELSE brands.brief_updated_at END,
             feedback_md = COALESCE(brands.feedback_md, EXCLUDED.feedback_md),
             updated_at = now()`,
          [stem, b.brief ?? null, b.brief != null ? b.briefAt ?? null : null, b.feedback ?? null],
        );
      } catch (err) {
        fail(`brand ${stem}`, err);
        continue;
      }
    }
    stats.brands++;
  }
}

// ---------------------------------------------------------------- main

async function main(): Promise<void> {
  console.log(
    `backfill ${DRY ? "(dry run: no database writes, no uploads)" : ""}` +
      (ONLY_RUN ? ` only run ${ONLY_RUN}` : ""),
  );

  const store = DRY ? null : await blobStore();
  if (store) console.log(`blob store: ${store.kind}`);

  await backfillRuns();
  if (!ONLY_RUN) {
    await backfillDecks();
    await backfillBrandFolder();
    await backfillFeedback();
    await writeBrands();
  }

  const total = uploads.reduce((s, u) => s + u.size, 0);
  console.log(`\n${DRY ? "would upload" : "uploading"} ${uploads.length} objects (${fmtBytes(total)})`);
  await runUploads(store);

  console.log("\n=== summary" + (DRY ? " (dry run)" : "") + " ===");
  console.log(`runs:          ${stats.runs} (${DRY ? "would insert" : "new"} ${stats.runsNew})`);
  console.log(`checkpoints:   ${stats.checkpoints}`);
  console.log(`ledger rows:   ${stats.ledgerRows}`);
  console.log(`tweaks:        ${stats.tweakRows}`);
  console.log(`brands:        ${stats.brands}`);
  console.log(
    `objects:       ${stats.objectsUploaded} ${DRY ? "to upload" : "uploaded"} ` +
      `(${fmtBytes(stats.bytesUploaded)}), ${stats.objectsSkipped} already there ` +
      `(${fmtBytes(stats.bytesSkipped)})`,
  );
  if (skipped.length > 0) {
    console.log(`\nskipped (${skipped.length}):`);
    for (const s of skipped) console.log(`  - ${s.item}: ${s.reason}`);
  }
  if (errors.length > 0) {
    console.log(`\nERRORS (${errors.length}):`);
    for (const e of errors) console.log(`  ! ${e.item}: ${e.reason}`);
  }
}

let code = 0;
try {
  await main();
  if (errors.length > 0) code = 1;
} catch (err) {
  console.error("backfill failed:", err);
  code = 1;
} finally {
  if (!DRY) await pool().end().catch(() => {});
}
process.exit(code);
