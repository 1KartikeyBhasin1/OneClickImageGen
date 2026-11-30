import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { MAX_RENDERS_PER_RUN, RUNS_DIR } from "../config.ts";

/**
 * Run store: the filesystem *is* the state machine.
 *
 * Every stage writes its output as a JSON checkpoint before the next stage
 * starts, so a crash, a rate limit or a closed browser tab costs you one stage,
 * not the whole campaign. The approval gate works the same way — Phase A simply
 * stops after writing its checkpoints.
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

export function runDir(runId: string): string {
  return path.join(RUNS_DIR, runId);
}

/**
 * A run id as this program makes them: `20261130-121500-pradhan-lite`.
 *
 * Anything that takes one off a URL checks it here first. The id becomes a path
 * under `runs/`, so an unchecked one is a way to read any file on the machine.
 */
export function isRunId(given: string): boolean {
  return /^\d{8}-\d{6}-[a-z0-9][a-z0-9-]*$/.test(given);
}

/**
 * The client's folder, recovered from a run id.
 *
 * A run id is `<date>-<time>-<stem>-lite`, so the stem is what is left after the
 * two numeric segments and the suffix come off. The brand's assets, its
 * reference images and its feedback file are all keyed on it, which is why
 * rendering a saved campaign needs no extra argument.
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

export async function initRun(runId: string): Promise<string> {
  const dir = runDir(runId);
  for (const sub of ["", "reference", "assets", "reels", "exports"]) {
    await mkdir(path.join(dir, sub), { recursive: true });
  }
  return dir;
}

export async function saveJson(runId: string, name: string, data: unknown): Promise<string> {
  const file = path.join(runDir(runId), `${name}.json`);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(data, null, 2), "utf8");
  return file;
}

/**
 * Re-read a checkpoint *through its schema*. A hand-edited concept.json that
 * no longer matches the contract fails here, loudly, instead of halfway through
 * a paid render loop.
 */
export async function loadJson<S extends z.ZodType>(
  runId: string,
  name: string,
  schema: S,
): Promise<z.output<S>> {
  const file = path.join(runDir(runId), `${name}.json`);
  const parsed = schema.safeParse(JSON.parse(await readFile(file, "utf8")));
  if (!parsed.success) {
    throw new Error(`${name}.json does not match its schema:\n${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}

export async function exists(runId: string, name: string): Promise<boolean> {
  try {
    await readFile(path.join(runDir(runId), `${name}.json`), "utf8");
    return true;
  } catch {
    return false;
  }
}

export async function saveBinary(runId: string, rel: string, data: Buffer): Promise<string> {
  const file = path.join(runDir(runId), rel);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, data);
  return file;
}

export async function saveText(runId: string, rel: string, text: string): Promise<string> {
  const file = path.join(runDir(runId), rel);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text, "utf8");
  return file;
}

// ── cost ledger ───────────────────────────────────────────────────────────────

export async function record(runId: string, entry: Omit<LedgerEntry, "at">): Promise<void> {
  const line = JSON.stringify({ at: new Date().toISOString(), ...entry });
  await appendFile(path.join(runDir(runId), "ledger.jsonl"), `${line}\n`, "utf8");
}

export async function readLedger(runId: string): Promise<LedgerEntry[]> {
  try {
    const raw = await readFile(path.join(runDir(runId), "ledger.jsonl"), "utf8");
    return raw
      .split("\n")
      .filter((l) => l.trim().length > 0)
      .map((l) => JSON.parse(l) as LedgerEntry);
  } catch {
    return [];
  }
}

export async function runCost(runId: string): Promise<{ total: number; claude: number; image: number; renders: number }> {
  const entries = await readLedger(runId);
  const claude = entries.filter((e) => e.kind === "claude").reduce((s, e) => s + e.costUsd, 0);
  const image = entries.filter((e) => e.kind === "image").reduce((s, e) => s + e.costUsd, 0);
  return {
    total: claude + image,
    claude,
    image,
    renders: entries.filter((e) => e.kind === "image").length,
  };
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
        `Raise MAX_RENDERS_PER_RUN in .env.local if this is expected.`,
    );
  }
}
