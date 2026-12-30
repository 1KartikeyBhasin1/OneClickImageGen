/**
 * One-off backfill: copy the old plans/ folder into Postgres and the blob
 * store (S3).
 *
 *   npm run backfill-plans -- [--dry-run] [--only <client>]
 *
 * What goes where:
 *   plans/<c>/client.json, sources.json   -> plan_clients
 *   plans/<c>/<key>.json (+ .verdict.json) -> plans
 *   plans/<c>/<key>.pdf                   -> blob plans/<c>/<key>.pdf
 *   plans/<c>/feedback.jsonl              -> plan_feedback
 *   plans/<c>/rejected/<key>.<stamp>.json -> plan_rejections
 *   plans/<c>/ledger.jsonl                -> plan_ledger
 *   plans/<c>/<month>.scope.json          -> plan_scopes
 *   plans/<c>/library/*                   -> blob plans/<c>/library/*
 *   plans/skipped.json                    -> plan_skipped
 *
 * Idempotent: rows already there are left alone (plans, rejections, scopes
 * and skipped months use ON CONFLICT DO NOTHING; feedback and ledger rows
 * are only inserted for a client that has none yet; a client's name, line
 * and links only fill empty columns), and an upload is skipped when an object
 * of the same size is already there. Safe to re-run after a failure.
 *
 * --dry-run touches neither the database nor the bucket.
 */

import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { pool, query, tx } from "../src/db/client.ts";
import { migrate } from "../src/db/migrate.ts";
import { blobStore } from "../src/storage/blob.ts";
import { contentTypeOf, planLibraryKey, planPdfKey } from "../src/storage/keys.ts";

const PLANS_DIR = process.env.PLANS_DIR ?? "plans";
const CLIENT = /^[a-z0-9][a-z0-9-]*$/;
const PLAN_KEY = /^\d{4}-\d{2}(-\d{2})?$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

const argv = process.argv.slice(2);
const DRY = argv.includes("--dry-run");
const onlyIdx = argv.indexOf("--only");
const ONLY = onlyIdx >= 0 ? argv[onlyIdx + 1] : undefined;

const stats = {
  clients: 0,
  plans: 0,
  plansNew: 0,
  feedback: 0,
  rejections: 0,
  ledger: 0,
  scopes: 0,
  skippedMonths: 0,
  uploaded: 0,
  uploadSkipped: 0,
};
const problems: string[] = [];

async function readJson<T>(file: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as T;
  } catch {
    return undefined;
  }
}

async function readLines<T>(file: string): Promise<T[]> {
  const raw = await readFile(file, "utf8").catch(() => "");
  const out: T[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as T);
    } catch {
      problems.push(`${file}: a line that does not parse was skipped`);
    }
  }
  return out;
}

async function mtime(file: string): Promise<Date | null> {
  return (await stat(file).catch(() => null))?.mtime ?? null;
}

/** "2026-12-16T09-44-39-534Z" (a file-name stamp) -> "2026-12-16T09:44:39.534Z". */
function fromStamp(stamp: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/.exec(stamp);
  return m ? `${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z` : null;
}

async function upload(key: string, file: string): Promise<void> {
  const store = await blobStore();
  const size = (await stat(file)).size;
  const there = DRY ? null : await store.head(key);
  if (there && there.size === size) {
    stats.uploadSkipped++;
    return;
  }
  if (!DRY) await store.put(key, await readFile(file), { contentType: contentTypeOf(key) });
  stats.uploaded++;
}

async function clientCount(table: string, client: string): Promise<number> {
  if (DRY) return 0;
  const r = await query<{ n: string }>(`SELECT count(*) AS n FROM ${table} WHERE client = $1`, [client]);
  return Number(r.rows[0]?.n ?? 0);
}

async function backfillClient(client: string): Promise<void> {
  const dir = path.join(PLANS_DIR, client);
  const files = (await readdir(dir)).sort();
  stats.clients++;

  // ---- the client row
  const info = await readJson<{ name?: string; descriptor?: string; added?: string }>(
    path.join(dir, "client.json"),
  );
  const sources = await readJson<unknown>(path.join(dir, "sources.json"));
  if (!DRY) {
    await query(
      `INSERT INTO plan_clients (key, name, descriptor, added_at, sources)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (key) DO UPDATE SET
         name = COALESCE(plan_clients.name, EXCLUDED.name),
         descriptor = CASE WHEN plan_clients.descriptor = '' THEN EXCLUDED.descriptor ELSE plan_clients.descriptor END,
         added_at = COALESCE(plan_clients.added_at, EXCLUDED.added_at),
         sources = COALESCE(plan_clients.sources, EXCLUDED.sources)`,
      [
        client,
        info?.name?.trim() || null,
        info?.descriptor?.trim() ?? "",
        info?.added ? new Date(info.added) : null,
        sources ? JSON.stringify(sources) : null,
      ],
    );
  }

  // ---- plans, their verdicts and PDFs
  for (const f of files) {
    if (!f.endsWith(".json")) continue;
    const key = f.slice(0, -5);
    if (!PLAN_KEY.test(key)) continue;
    const doc = await readJson<unknown>(path.join(dir, f));
    if (!doc) {
      problems.push(`${client}/${f}: not valid JSON, skipped`);
      continue;
    }
    stats.plans++;
    const verdict = await readJson<unknown>(path.join(dir, `${key}.verdict.json`));
    const jsonAt = (await mtime(path.join(dir, f))) ?? new Date();
    const pdfFile = path.join(dir, `${key}.pdf`);
    const pdfAt = await mtime(pdfFile);
    if (!DRY) {
      const r = await query(
        `INSERT INTO plans (client, key, doc, verdict, updated_at, pdf_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (client, key) DO NOTHING`,
        [client, key, JSON.stringify(doc), verdict ? JSON.stringify(verdict) : null, jsonAt, pdfAt],
      );
      if (r.rowCount) stats.plansNew++;
    } else {
      stats.plansNew++;
    }
    if (pdfAt) await upload(planPdfKey(client, key), pdfFile);
  }

  // ---- feedback, and the rejected versions it explains
  type Fb = { at: string; plan: string; verdict: string; reason?: string; headline?: string };
  const feedback = await readLines<Fb>(path.join(dir, "feedback.jsonl"));
  if (feedback.length && (await clientCount("plan_feedback", client)) === 0) {
    if (!DRY) {
      await tx(async (c) => {
        for (const e of feedback) {
          if (e.verdict !== "approved" && e.verdict !== "rejected") continue;
          await c.query(
            `INSERT INTO plan_feedback (client, at, plan, verdict, reason, headline)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [client, e.at, e.plan, e.verdict, e.reason ?? "", e.headline ?? ""],
          );
        }
      });
    }
    stats.feedback += feedback.length;
  }
  const reasons = new Map<string, string>();
  for (const e of feedback) {
    if (e.verdict === "rejected") reasons.set(`${e.plan}.${e.at.replace(/[:.]/g, "-")}`, e.reason ?? "");
  }
  const rejectedDir = path.join(dir, "rejected");
  for (const f of (await readdir(rejectedDir).catch(() => [] as string[])).sort()) {
    if (!f.endsWith(".json")) continue;
    const stem = f.slice(0, -5);
    const dot = stem.indexOf(".");
    const plan = stem.slice(0, dot);
    const at = fromStamp(stem.slice(dot + 1));
    const doc = await readJson<unknown>(path.join(rejectedDir, f));
    if (dot < 0 || !PLAN_KEY.test(plan) || !at || !doc) {
      problems.push(`${client}/rejected/${f}: not a rejected plan this script can read, skipped`);
      continue;
    }
    if (!DRY) {
      await query(
        `INSERT INTO plan_rejections (client, plan, at, reason, doc)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (client, plan, at) DO NOTHING`,
        [client, plan, at, reasons.get(stem) ?? "", JSON.stringify(doc)],
      );
    }
    stats.rejections++;
  }

  // ---- ledger
  type Line = { at?: string; plan?: string; week?: string; what?: string; model?: string; costUsd?: number; tokens?: unknown };
  const ledger = await readLines<Line>(path.join(dir, "ledger.jsonl"));
  if (ledger.length && (await clientCount("plan_ledger", client)) === 0) {
    if (!DRY) {
      await tx(async (c) => {
        for (const l of ledger) {
          await c.query(
            `INSERT INTO plan_ledger (client, at, plan, what, model, cost_usd, tokens)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [
              client,
              l.at ? new Date(l.at) : new Date(),
              l.plan ?? l.week ?? "",
              l.what ?? "",
              l.model ?? "",
              l.costUsd ?? 0,
              l.tokens ? JSON.stringify(l.tokens) : null,
            ],
          );
        }
      });
    }
    stats.ledger += ledger.length;
  }

  // ---- scopes
  for (const f of files) {
    if (!f.endsWith(".scope.json")) continue;
    const month = f.slice(0, -".scope.json".length);
    const doc = await readJson<unknown>(path.join(dir, f));
    if (!MONTH.test(month) || !doc) {
      problems.push(`${client}/${f}: skipped`);
      continue;
    }
    if (!DRY) {
      await query(
        `INSERT INTO plan_scopes (client, month, doc) VALUES ($1, $2, $3)
         ON CONFLICT (client, month) DO NOTHING`,
        [client, month, JSON.stringify(doc)],
      );
    }
    stats.scopes++;
  }

  // ---- uploaded library files
  const libDir = path.join(dir, "library");
  for (const f of (await readdir(libDir).catch(() => [] as string[])).sort()) {
    try {
      await upload(planLibraryKey(client, f), path.join(libDir, f));
    } catch (err) {
      problems.push(`${client}/library/${f}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

async function main(): Promise<void> {
  console.log(`backfill plans from ${PLANS_DIR}/${DRY ? " (dry run: no database writes, no uploads)" : ""}`);
  if (!DRY) {
    for (const m of await migrate()) console.log(`  applied ${m}`);
  }

  const entries = await readdir(PLANS_DIR, { withFileTypes: true }).catch(() => []);
  const clients = entries
    .filter((e) => e.isDirectory() && CLIENT.test(e.name))
    .map((e) => e.name)
    .filter((c) => !ONLY || c === ONLY)
    .sort();
  for (const c of clients) {
    try {
      await backfillClient(c);
      console.log(`  ${c}`);
    } catch (err) {
      problems.push(`${c}: ${err instanceof Error ? err.message : String(err)}`);
      console.log(`  ${c}: FAILED`);
    }
  }

  if (!ONLY) {
    const skipped = await readJson<Record<string, unknown>>(path.join(PLANS_DIR, "skipped.json"));
    for (const [month, list] of Object.entries(skipped ?? {})) {
      if (!MONTH.test(month) || !Array.isArray(list)) continue;
      const keys = list.filter((k): k is string => typeof k === "string" && CLIENT.test(k));
      if (!keys.length) continue;
      if (!DRY) {
        await query(
          `INSERT INTO plan_skipped (month, clients) VALUES ($1, $2) ON CONFLICT (month) DO NOTHING`,
          [month, keys],
        );
      }
      stats.skippedMonths++;
    }
  }

  console.log(`\n=== summary${DRY ? " (dry run)" : ""} ===`);
  console.log(`clients:      ${stats.clients}`);
  console.log(`plans:        ${stats.plans} (${DRY ? "would insert" : "inserted"} ${stats.plansNew})`);
  console.log(`feedback:     ${stats.feedback}`);
  console.log(`rejections:   ${stats.rejections}`);
  console.log(`ledger rows:  ${stats.ledger}`);
  console.log(`scopes:       ${stats.scopes}`);
  console.log(`skipped:      ${stats.skippedMonths} month(s)`);
  console.log(`objects:      ${stats.uploaded} ${DRY ? "to upload" : "uploaded"}, ${stats.uploadSkipped} already there`);
  if (problems.length) {
    console.log(`\nproblems (${problems.length}):`);
    for (const p of problems) console.log(`  - ${p}`);
    process.exitCode = 1;
  }
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => pool().end().catch(() => undefined));
