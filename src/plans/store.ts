import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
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
  if (await isArchived(key)) {
    throw new Error(
      `${clean} was a client before and is archived. Restore them from Archived clients at the foot of the page instead.`,
    );
  }
  await mkdir(clientDir(key), { recursive: true });
  const info: ClientInfo = { name: clean, descriptor: descriptor.trim().replace(/\s+/g, " "), added: new Date().toISOString() };
  await writeFile(clientInfoPath(key), JSON.stringify(info, null, 2) + "\n", "utf8");
  return key;
}

/**
 * Clients who have left: their folder moved whole to `plans/_archived/<key>/`,
 * plans, verdicts, links and uploads together. The leading underscore keeps
 * it out of the client list (see isClientKey), so an archived client is off
 * the page and out of "write every plan", and nothing of theirs is lost.
 * Restoring moves the folder back.
 */
export const ARCHIVE_DIR = path.join(PLANS_DIR, "_archived");

export type ArchivedClient = {
  key: string;
  name: string;
  descriptor: string;
  plans: number;
  archived: string;
};

function archivedDir(client: string): string {
  if (!isClientKey(client)) throw new Error(`"${client}" is not a client key.`);
  return path.join(ARCHIVE_DIR, client);
}

async function exists(p: string): Promise<boolean> {
  return stat(p).then(() => true, () => false);
}

export async function isArchived(client: string): Promise<boolean> {
  return isClientKey(client) && exists(archivedDir(client));
}

export async function archiveClient(client: string): Promise<void> {
  if (!(await listClients()).includes(client)) throw new Error(`No client called ${client}.`);
  if (await exists(archivedDir(client))) {
    throw new Error(`An archived client called ${client} already exists. Restore or remove that one first.`);
  }
  await mkdir(ARCHIVE_DIR, { recursive: true });
  await writeFile(
    path.join(clientDir(client), "archived.json"),
    JSON.stringify({ archived: new Date().toISOString() }, null, 2) + "\n",
    "utf8",
  );
  try {
    await rename(clientDir(client), archivedDir(client));
  } catch (err) {
    await unlink(path.join(clientDir(client), "archived.json")).catch(() => undefined);
    throw new Error(
      `Could not move ${client}'s folder: ${err instanceof Error ? err.message : String(err)}. ` +
        "If a file of theirs is open (a PDF, or OneDrive is syncing), close it and try again.",
    );
  }
}

export async function restoreClient(client: string): Promise<void> {
  if (!(await isArchived(client))) throw new Error(`No archived client called ${client}.`);
  if ((await listClients()).includes(client)) {
    throw new Error(`A client called ${client} is already on the page. Remove or rename it first.`);
  }
  try {
    await rename(archivedDir(client), clientDir(client));
  } catch (err) {
    throw new Error(
      `Could not move ${client}'s folder back: ${err instanceof Error ? err.message : String(err)}. ` +
        "If a file of theirs is open, close it and try again.",
    );
  }
  await unlink(path.join(clientDir(client), "archived.json")).catch(() => undefined);
}

/** Archived clients, most recently archived first, named as their last plan names them. */
export async function listArchived(): Promise<ArchivedClient[]> {
  const entries = await readdir(ARCHIVE_DIR, { withFileTypes: true }).catch(() => []);
  const out: ArchivedClient[] = [];
  for (const e of entries.filter((d) => d.isDirectory() && isClientKey(d.name))) {
    const dir = archivedDir(e.name);
    const files = await readdir(dir).catch(() => [] as string[]);
    const plans = files.filter((f) => f.endsWith(".json") && KEY.test(f.slice(0, -5))).sort();
    const json = async <T>(f: string): Promise<Partial<T>> =>
      JSON.parse(await readFile(path.join(dir, f), "utf8").catch(() => "{}")) as Partial<T>;
    type Named = { client: { name: string; descriptor: string } };
    const latest: Partial<Named> = plans.length
      ? await json<Named>(plans[plans.length - 1]!).catch(() => ({}))
      : {};
    const info = await json<ClientInfo>("client.json").catch(() => ({}) as Partial<ClientInfo>);
    const when = await json<{ archived: string }>("archived.json").catch(() => ({}) as Partial<{ archived: string }>);
    out.push({
      key: e.name,
      name: latest.client?.name ?? info.name ?? e.name,
      descriptor: latest.client?.descriptor ?? info.descriptor ?? "",
      plans: plans.length,
      archived: when.archived ?? "",
    });
  }
  return out.sort((a, b) => b.archived.localeCompare(a.archived));
}
