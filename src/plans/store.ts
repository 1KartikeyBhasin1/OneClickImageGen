import { mkdir, readdir, readFile, rm, stat, unlink, writeFile } from "node:fs/promises";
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
 * client list: a client exists for this flow once their folder does, made by
 * Add client (see createClient) or by importing one of their plans.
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

/**
 * A client added from the plans page, before they have any plan: their name
 * and what they do, in `plans/<client>/client.json`. Once plans exist, the
 * latest plan's name and line are what the page shows; this stays as the
 * record of how the client was added.
 */
export type ClientInfo = { name: string; descriptor: string; added: string };

export function clientInfoPath(client: string): string {
  return path.join(clientDir(client), "client.json");
}

export async function readClientInfo(client: string): Promise<ClientInfo | undefined> {
  try {
    const raw = JSON.parse(await readFile(clientInfoPath(client), "utf8")) as Partial<ClientInfo>;
    if (typeof raw.name !== "string" || !raw.name.trim()) return undefined;
    return { name: raw.name.trim(), descriptor: (raw.descriptor ?? "").trim(), added: raw.added ?? "" };
  } catch {
    return undefined;
  }
}

/** "Dr. Mehta's Clinic" → "dr-mehta-s-clinic": a folder name, lower case. */
export function keyFromName(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "");
}

/** Start a client's folder. Refuses a name already taken, so nothing is overwritten. */
export async function createClient(name: string, descriptor: string): Promise<string> {
  const clean = name.trim().replace(/\s+/g, " ");
  if (!clean) throw new Error("Give the client a name.");
  const key = keyFromName(clean);
  if (!isClientKey(key)) throw new Error(`"${clean}" needs at least one letter or number in it.`);
  if ((await listClients()).includes(key)) {
    throw new Error(`There is already a client called ${key}.`);
  }
  await mkdir(clientDir(key), { recursive: true });
  const info: ClientInfo = { name: clean, descriptor: descriptor.trim().replace(/\s+/g, " "), added: new Date().toISOString() };
  await writeFile(clientInfoPath(key), JSON.stringify(info, null, 2) + "\n", "utf8");
  return key;
}

/**
 * A client who has left, removed for good: their whole folder — plans, PDFs,
 * verdicts, scopes, links, uploads — is deleted, and they leave the page and
 * every batch. Their folders in the reels repo and the studio are not theirs
 * to delete here and are left alone. If the plans folder was committed, git
 * still has the old copy.
 */
export async function deleteClient(client: string): Promise<void> {
  if (!(await listClients()).includes(client)) throw new Error(`No client called ${client}.`);
  // A client who has left is not on hold any more.
  if ((await readHolds())[client]) await setHold(client, null);
  try {
    await rm(clientDir(client), { recursive: true, force: false });
  } catch (err) {
    throw new Error(
      `Could not delete ${client}'s folder: ${err instanceof Error ? err.message : String(err)}. ` +
        "If a file of theirs is open (a PDF, or OneDrive is syncing), close it and try again.",
    );
  }
}

/**
 * Clients left out of a month's batch: a client who pauses for a month and comes back
 * the next. Kept for the whole team in plans/skipped.json, as { "2027-01": ["kreo-health"] }.
 * A skip holds for that month only, and only for writing every missing plan at once (the
 * page's top button, `plan next all`): the client's own Write button still works.
 */
const SKIPPED_FILE = () => path.join(PLANS_DIR, "skipped.json");

export async function readSkipped(): Promise<Record<string, string[]>> {
  const raw = await readFile(SKIPPED_FILE(), "utf8").catch(() => "");
  if (!raw.trim()) return {};
  const data = JSON.parse(raw) as unknown;
  const out: Record<string, string[]> = {};
  if (data && typeof data === "object" && !Array.isArray(data)) {
    for (const [month, keys] of Object.entries(data as Record<string, unknown>)) {
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || !Array.isArray(keys)) continue;
      const list = keys.filter((k): k is string => typeof k === "string" && isClientKey(k));
      if (list.length) out[month] = [...new Set(list)].sort();
    }
  }
  return out;
}

export async function skippedFor(month: string): Promise<string[]> {
  return (await readSkipped())[month] ?? [];
}

/** Replace a month's skipped clients. An empty list removes the month from the file. */
export async function setSkipped(month: string, clients: string[]): Promise<string[]> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error(`"${month}" is not a month (YYYY-MM).`);
  const known = new Set(await listClients());
  for (const c of clients) {
    if (!isClientKey(c) || !known.has(c)) throw new Error(`"${c}" is not a client.`);
  }
  const all = await readSkipped();
  const list = [...new Set(clients)].sort();
  if (list.length) all[month] = list;
  else delete all[month];
  const sorted = Object.fromEntries(Object.entries(all).sort(([a], [b]) => a.localeCompare(b)));
  await mkdir(PLANS_DIR, { recursive: true });
  await writeFile(SKIPPED_FILE(), JSON.stringify(sorted, null, 2) + "\n");
  return list;
}

/**
 * Clients on hold: not paid for the month, or the next one. Kept for the whole team in
 * plans/holds.json, as { "kreo-health": { "since": "2026-12-29", "reason": "January unpaid" } }.
 * Unlike a skip, a hold is not for one month: it lasts until the client is resumed. While on
 * hold nothing is written for the client — no plan, no rewrite, since each is a paid Claude
 * call — they are left out of writing every missing plan, and their tasks leave the to-do.
 * Their plans and files are kept as they are.
 */
export type Hold = { since: string; reason: string };

const HOLDS_FILE = () => path.join(PLANS_DIR, "holds.json");

export async function readHolds(): Promise<Record<string, Hold>> {
  const raw = await readFile(HOLDS_FILE(), "utf8").catch(() => "");
  if (!raw.trim()) return {};
  const data = JSON.parse(raw) as unknown;
  const out: Record<string, Hold> = {};
  if (data && typeof data === "object" && !Array.isArray(data)) {
    for (const [key, h] of Object.entries(data as Record<string, unknown>)) {
      if (!isClientKey(key) || !h || typeof h !== "object") continue;
      const { since, reason } = h as { since?: unknown; reason?: unknown };
      out[key] = {
        since: typeof since === "string" ? since : "",
        reason: typeof reason === "string" ? reason : "",
      };
    }
  }
  return out;
}

export async function holdOf(client: string): Promise<Hold | null> {
  return (await readHolds())[client] ?? null;
}

/** Put a client on hold (with a reason), or resume them (null). */
export async function setHold(client: string, hold: { reason: string } | null): Promise<Hold | null> {
  if (!isClientKey(client) || !(await listClients()).includes(client)) throw new Error(`"${client}" is not a client.`);
  const all = await readHolds();
  if (hold) {
    all[client] = {
      since: all[client]?.since || new Date().toLocaleDateString("en-CA"),
      reason: hold.reason.trim().slice(0, 300) || "Payment pending",
    };
  } else {
    delete all[client];
  }
  const sorted = Object.fromEntries(Object.entries(all).sort(([a], [b]) => a.localeCompare(b)));
  await mkdir(PLANS_DIR, { recursive: true });
  await writeFile(HOLDS_FILE(), JSON.stringify(sorted, null, 2) + "\n");
  return all[client] ?? null;
}
