import { mkdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { MAX_RENDERS_PER_RUN, RUNS_DIR } from "../config.ts";
import { query } from "../db/client.ts";
import { blobStore } from "../storage/blob.ts";
import { runKey, RUNS_PREFIX } from "../storage/keys.ts";

/**
 * Run store: Postgres holds the state, the blob store holds the bytes.
 *
 * Every stage still writes its output as a checkpoint before the next stage
 * starts, so a crash, a rate limit or a closed browser tab costs you one stage,
 * not the whole campaign. JSON checkpoints (status, lite-campaign, ...) are rows
 * in run_checkpoints; the ledger and tweak log are rows; images and text files
 * (campaign.md, source.txt) are objects under runs/{runId}/ in the blob store.
 */

export type LedgerEntry = {
  at: string;
  stage: string;
  /**
   * "note" is for lines that cost nothing — a stage summary, a skipped or
   * failed asset. Kept out of "image" deliberately: `assertRenderBudget`
   * counts image entries, and a render that failed produced no pixels, so
   * charging it against the cap would let a flaky batch eat the budget.
   */
  kind: "claude" | "image" | "note";
  model: string;
  costUsd: number;
  detail: string;
  /**
   * Token counts, where the stage has them. `cacheRead` is the number worth
   * watching: it is the only evidence that a cache breakpoint is actually
   * working, since a silently-missing cache costs 10x and looks identical.
   */
  tokens?: { in: number; out: number; cacheWrite: number; cacheRead: number };
};

/**
 * The run's folder on local disk. Only meaningful with STORAGE_DRIVER=local and
 * for the legacy stages/scripts; new code reads and writes through the
 * functions below instead.
 */
export function runDir(runId: string): string {
  return path.join(RUNS_DIR, runId);
}

/**
 * A run id as this program makes them: `20261130-121500-pradhan-lite`.
 *
 * Anything that takes one off a URL checks it here first. The id becomes a key
 * under `runs/`, so an unchecked one is a way to read any object.
 */
export function isRunId(given: string): boolean {
  return /^\d{8}-\d{6}-[a-z0-9][a-z0-9-]*$/.test(given);
}

/**
 * The client's folder, recovered from a run id.
 *
 * A run id is `<date>-<time>-<stem>-lite`, so the stem is what is left after the
 * two numeric segments and the suffix come off.
 */
export function stemFromRunId(runId: string): string {
  return runId
    .split("-")
    .filter((p) => !/^\d+$/.test(p) && p !== "lite")
    .join("-");
}

export function slugify(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 40) || "campaign"
  );
}

/** Sortable and human-readable: 20261125-143002-acme-refill. */
export function newRunId(label: string): string {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "").replace("T", "-");
  return `${stamp}-${slugify(label)}`;
}

/** Make sure the runs row exists; every other table hangs off it. */
export async function ensureRun(runId: string, createdBy?: string): Promise<void> {
  if (!isRunId(runId)) throw new Error(`not a run id: "${runId}"`);
  await query(
    `INSERT INTO runs (id, stem, created_by) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING`,
    [runId, stemFromRunId(runId), createdBy ?? null],
  );
}

export async function initRun(runId: string, createdBy?: string): Promise<string> {
  await ensureRun(runId, createdBy);
  const dir = runDir(runId);
  if ((await blobStore()).kind === "local") {
    // Legacy stages still write straight into these folders.
    for (const sub of ["", "reference", "assets", "reels", "exports"]) {
      await mkdir(path.join(dir, sub), { recursive: true });
    }
  }
  return dir;
}

/** True when the run has a row. */
export async function runExists(runId: string): Promise<boolean> {
  if (!isRunId(runId)) return false;
  const r = await query(`SELECT 1 FROM runs WHERE id = $1`, [runId]);
  return (r.rowCount ?? 0) > 0;
}

/** Every run id, newest first (ids start with a sortable timestamp). */
export async function listRunIds(limit = 1000): Promise<string[]> {
  const r = await query<{ id: string }>(`SELECT id FROM runs ORDER BY id DESC LIMIT $1`, [limit]);
  return r.rows.map((x) => x.id);
}

// ── JSON checkpoints ──────────────────────────────────────────────────────────

type StatusLike = {
  phase?: string;
  startedAt?: string;
  updatedAt?: string;
  request?: { stem?: string };
};

export async function saveJson(runId: string, name: string, data: unknown): Promise<string> {
  await ensureRun(runId);
  await query(
    `INSERT INTO run_checkpoints (run_id, name, data, updated_at) VALUES ($1, $2, $3, now())
     ON CONFLICT (run_id, name) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
    [runId, name, JSON.stringify(data)],
  );
  if (name === "status" && data && typeof data === "object") {
    const s = data as StatusLike;
    await query(
      `UPDATE runs SET
         phase = COALESCE($2, phase),
         stem = COALESCE($3, stem),
         started_at = COALESCE($4::timestamptz, started_at),
         updated_at = COALESCE($5::timestamptz, now())
       WHERE id = $1`,
      [runId, s.phase ?? null, s.request?.stem ?? null, s.startedAt ?? null, s.updatedAt ?? null],
    );
  }
  return `${runId}/${name}`;
}

/** The checkpoint as stored, unvalidated; null when missing. */
export async function loadJsonRaw(runId: string, name: string): Promise<unknown | null> {
  if (!isRunId(runId)) return null;
  const r = await query<{ data: unknown }>(
    `SELECT data FROM run_checkpoints WHERE run_id = $1 AND name = $2`,
    [runId, name],
  );
  return r.rows[0]?.data ?? null;
}

/**
 * Re-read a checkpoint *through its schema*. A checkpoint that no longer matches
 * the contract fails here, loudly, instead of halfway through a paid render loop.
 */
export async function loadJson<S extends z.ZodType>(
  runId: string,
  name: string,
  schema: S,
): Promise<z.output<S>> {
  const raw = await loadJsonRaw(runId, name);
  if (raw === null) throw new Error(`${runId}: no "${name}" checkpoint`);
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`${name}.json does not match its schema:\n${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}

export async function exists(runId: string, name: string): Promise<boolean> {
  return (await loadJsonRaw(runId, name)) !== null;
}

// ── run files (images, campaign.md, source.txt) ──────────────────────────────

export async function saveBinary(runId: string, rel: string, data: Buffer): Promise<string> {
  await ensureRun(runId);
  const key = runKey(runId, rel);
  await (await blobStore()).put(key, data);
  return key;
}

export async function saveText(runId: string, rel: string, text: string): Promise<string> {
  await ensureRun(runId);
  const key = runKey(runId, rel);
  await (await blobStore()).put(key, text);
  return key;
}

/** null when missing. */
export async function readRunBinary(runId: string, rel: string): Promise<Buffer | null> {
  return (await blobStore()).get(runKey(runId, rel));
}

/** null when missing. */
export async function readRunText(runId: string, rel: string): Promise<string | null> {
  return (await blobStore()).getText(runKey(runId, rel));
}

export async function runFileExists(runId: string, rel: string): Promise<boolean> {
  return (await blobStore()).exists(runKey(runId, rel));
}

/**
 * Files directly inside a run sub-folder, as bare names: listRunFiles(id,
 * "images") gives ["a.png", "b.png"], not the files under images/raw/.
 */
export async function listRunFiles(runId: string, sub: string): Promise<string[]> {
  const prefix = runKey(runId, sub) + "/";
  const all = await (await blobStore()).list(prefix);
  return all.map((o) => o.key.slice(prefix.length)).filter((n) => n.length > 0 && !n.includes("/"));
}

export async function copyRunFile(runId: string, fromRel: string, toRel: string): Promise<void> {
  await (await blobStore()).copy(runKey(runId, fromRel), runKey(runId, toRel));
}

export async function deleteRunFile(runId: string, rel: string): Promise<void> {
  await (await blobStore()).delete(runKey(runId, rel));
}

/** A short-lived URL for a run file, or null with the local driver. */
export async function presignRunFile(runId: string, rel: string): Promise<string | null> {
  return (await blobStore()).presignGet(runKey(runId, rel));
}

export { runKey, RUNS_PREFIX };

// ── tweak log ─────────────────────────────────────────────────────────────────

export async function appendTweak(runId: string, slug: string, entry: unknown): Promise<void> {
  await ensureRun(runId);
  await query(`INSERT INTO tweaks (run_id, slug, entry) VALUES ($1, $2, $3)`, [
    runId,
    slug,
    JSON.stringify(entry),
  ]);
}

/** Drop the newest tweak entry for one frame (used by revert). */
export async function removeLastTweak(runId: string, slug: string): Promise<void> {
  if (!isRunId(runId)) return;
  await query(
    `DELETE FROM tweaks WHERE id = (
       SELECT id FROM tweaks WHERE run_id = $1 AND slug = $2 ORDER BY id DESC LIMIT 1
     )`,
    [runId, slug],
  );
}

/** Oldest first, as the old tweaks.jsonl read. */
export async function readTweaks(runId: string): Promise<unknown[]> {
  if (!isRunId(runId)) return [];
  const r = await query<{ entry: unknown }>(
    `SELECT entry FROM tweaks WHERE run_id = $1 ORDER BY id`,
    [runId],
  );
  return r.rows.map((x) => x.entry);
}

// ── cost ledger ───────────────────────────────────────────────────────────────

export async function record(runId: string, entry: Omit<LedgerEntry, "at">): Promise<void> {
  await ensureRun(runId);
  await query(
    `INSERT INTO ledger (run_id, stage, kind, model, cost_usd, detail, tokens)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      runId,
      entry.stage,
      entry.kind,
      entry.model ?? "",
      entry.costUsd ?? 0,
      entry.detail ?? "",
      entry.tokens ? JSON.stringify(entry.tokens) : null,
    ],
  );
}

export async function readLedger(runId: string): Promise<LedgerEntry[]> {
  if (!isRunId(runId)) return [];
  const r = await query<{
    at: Date;
    stage: string;
    kind: LedgerEntry["kind"];
    model: string;
    cost_usd: number;
    detail: string;
    tokens: LedgerEntry["tokens"] | null;
  }>(
    `SELECT at, stage, kind, model, cost_usd, detail, tokens FROM ledger WHERE run_id = $1 ORDER BY id`,
    [runId],
  );
  return r.rows.map((x) => ({
    at: x.at.toISOString(),
    stage: x.stage,
    kind: x.kind,
    model: x.model,
    costUsd: Number(x.cost_usd),
    detail: x.detail,
    ...(x.tokens ? { tokens: x.tokens } : {}),
  }));
}

export async function runCost(runId: string): Promise<{ total: number; claude: number; image: number; renders: number }> {
  if (!isRunId(runId)) return { total: 0, claude: 0, image: 0, renders: 0 };
  const r = await query<{ claude: number | null; image: number | null; renders: string }>(
    `SELECT
       SUM(cost_usd) FILTER (WHERE kind = 'claude') AS claude,
       SUM(cost_usd) FILTER (WHERE kind = 'image')  AS image,
       COUNT(*)      FILTER (WHERE kind = 'image')  AS renders
     FROM ledger WHERE run_id = $1`,
    [runId],
  );
  const row = r.rows[0];
  const claude = Number(row?.claude ?? 0);
  const image = Number(row?.image ?? 0);
  return { total: claude + image, claude, image, renders: Number(row?.renders ?? 0) };
}

/**
 * The hard stop. Called before every paid render, so a retry loop that goes
 * wrong hits a thrown error rather than your card.
 */
export async function assertRenderBudget(runId: string): Promise<void> {
  const { renders } = await runCost(runId);
  if (renders >= MAX_RENDERS_PER_RUN) {
    throw new Error(
      `Render budget exhausted: ${renders}/${MAX_RENDERS_PER_RUN} for run ${runId}. ` +
        `Raise MAX_RENDERS_PER_RUN in .env if this is expected.`,
    );
  }
}
