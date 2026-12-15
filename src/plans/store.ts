import { mkdir, readdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { periodKey } from "./dates.ts";
import { Plan } from "./schema.ts";

/**
 * Where plans live: `plans/<client>/<key>.json`, with the PDF beside it. The
 * key is the month for a monthly plan (`2027-01`) and the Monday for one of
 * the weekly plans that came before them (`2026-12-14`); both sort by date.
 *
 * The JSON is the plan and the PDF is a rendering of it. Edit the JSON and
 * re-render, never the other way round. One folder per client is also the
 * client list: a client exists for this flow once one plan of theirs is on
 * disk, which is how the earlier weeks reach the next week's plan.
 */

export const PLANS_DIR = process.env.PLANS_DIR ?? "plans";

/** A client key is a folder name, so it is checked before it becomes a path. */
export function isClientKey(key: string): boolean {
  return /^[a-z0-9][a-z0-9-]*$/.test(key);
}

export function clientDir(client: string): string {
  if (!isClientKey(client)) throw new Error(`"${client}" is not a client key.`);
  return path.join(PLANS_DIR, client);
}

const KEY = /^\d{4}-\d{2}(-\d{2})?$/;

/** "2027-01" or "2026-12-14": checked before it becomes a path. */
export function isPlanKey(key: string): boolean {
  return KEY.test(key);
}

export function planPath(client: string, key: string, ext: "json" | "pdf"): string {
  if (!isPlanKey(key)) throw new Error(`"${key}" is not a month or a date.`);
  return path.join(clientDir(client), `${key}.${ext}`);
}

/** Where the verdict on a plan is kept: see feedback.ts. */
export function verdictPath(client: string, key: string): string {
  return path.join(clientDir(client), `${checkedKey(key)}.verdict.json`);
}

function checkedKey(key: string): string {
  if (!isPlanKey(key)) throw new Error(`"${key}" is not a month or a date.`);
  return key;
}

export async function listClients(): Promise<string[]> {
  const entries = await readdir(PLANS_DIR, { withFileTypes: true }).catch(() => []);
  return entries
    .filter((e) => e.isDirectory() && isClientKey(e.name))
    .map((e) => e.name)
    .sort();
}

/** The keys of every plan this client has, oldest first. */
export async function listPlans(client: string): Promise<string[]> {
  const files = await readdir(clientDir(client)).catch(() => [] as string[]);
  return files
    .filter((f) => f.endsWith(".json") && isPlanKey(f.slice(0, -5)))
    .map((f) => f.slice(0, -5))
    .sort();
}

export async function loadPlan(client: string, key: string): Promise<Plan> {
  const raw = await readFile(planPath(client, key, "json"), "utf8");
  const parsed = Plan.safeParse(JSON.parse(raw));
  if (!parsed.success) {
    throw new Error(
      `${planPath(client, key, "json")} does not match the plan shape:\n` +
        parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n"),
    );
  }
  return parsed.data;
}

export async function savePlan(client: string, plan: Plan): Promise<string> {
  await mkdir(clientDir(client), { recursive: true });
  const key = periodKey(plan.period);
  const file = planPath(client, key, "json");
  await writeFile(file, JSON.stringify(plan, null, 2) + "\n", "utf8");
  // A plan written anew has not been reviewed, whatever the last one was.
  await unlink(verdictPath(client, key)).catch(() => undefined);
  return file;
}

export async function savePdf(client: string, key: string, pdf: Buffer): Promise<string> {
  await mkdir(clientDir(client), { recursive: true });
  const file = planPath(client, key, "pdf");
  await writeFile(file, pdf);
  return file;
}

/** Whether the PDF is older than its JSON, i.e. someone edited the plan since. */
export async function pdfIsStale(client: string, key: string): Promise<boolean> {
  const [j, p] = await Promise.all([
    stat(planPath(client, key, "json")).catch(() => null),
    stat(planPath(client, key, "pdf")).catch(() => null),
  ]);
  if (!j) return false;
  return !p || p.mtimeMs < j.mtimeMs;
}
