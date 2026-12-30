import { query, tx } from "../db/client.ts";
import { blobStore } from "../storage/blob.ts";
import { planClientPrefix, planPdfKey } from "../storage/keys.ts";
import { periodKey } from "./dates.ts";
import { Plan } from "./schema.ts";

/**
 * Where plans live: one row per plan in Postgres (`plans`), with its rendered
 * PDF in the blob store at `plans/<client>/<key>.pdf`. The key is the month
 * for a monthly plan (`2027-01`) and the Monday for one of the weekly plans
 * that came before them (`2026-12-14`); both sort by date.
 *
 * The JSON is the plan and the PDF is a rendering of it. Edit the JSON and
 * re-render, never the other way round. `plan_clients` is the client list: a
 * client exists for this flow once their row does, made by Add client (see
 * createClient) or by saving one of their plans.
 *
 * This used to be the plans/ folder; scripts/backfill-plans.ts copies an old
 * folder in.
 */

/** A client key is also part of a blob key, so it is checked before use. */
export function isClientKey(key: string): boolean {
  return /^[a-z0-9][a-z0-9-]*$/.test(key);
}

const KEY = /^\d{4}-\d{2}(-\d{2})?$/;

/** "2027-01" or "2026-12-14". */
export function isPlanKey(key: string): boolean {
  return KEY.test(key);
}

function checkClient(client: string): string {
  if (!isClientKey(client)) throw new Error(`"${client}" is not a client key.`);
  return client;
}

function checkKey(key: string): string {
  if (!isPlanKey(key)) throw new Error(`"${key}" is not a month or a date.`);
  return key;
}

/** Thrown when a plan is asked for that has not been written. */
export class PlanNotFoundError extends Error {
  constructor(client: string, key: string) {
    super(`No plan for ${client} ${key}.`);
  }
}

export async function listClients(): Promise<string[]> {
  const r = await query<{ key: string }>(`SELECT key FROM plan_clients ORDER BY key`);
  return r.rows.map((x) => x.key);
}

/** The keys of every plan this client has, oldest first. */
export async function listPlans(client: string): Promise<string[]> {
  const r = await query<{ key: string }>(
    `SELECT key FROM plans WHERE client = $1 ORDER BY key`,
    [checkClient(client)],
  );
  return r.rows.map((x) => x.key);
}

export async function loadPlan(client: string, key: string): Promise<Plan> {
  const r = await query<{ doc: unknown }>(
    `SELECT doc FROM plans WHERE client = $1 AND key = $2`,
    [checkClient(client), checkKey(key)],
  );
  if (!r.rows[0]) throw new PlanNotFoundError(client, key);
  const parsed = Plan.safeParse(r.rows[0].doc);
  if (!parsed.success) {
    throw new Error(
      `${client} ${key} does not match the plan shape:\n` +
        parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n"),
    );
  }
  return parsed.data;
}

/** Make the client's row if there is none, so a plan can hang off it. */
async function ensureClient(client: string): Promise<void> {
  await query(`INSERT INTO plan_clients (key) VALUES ($1) ON CONFLICT (key) DO NOTHING`, [
    checkClient(client),
  ]);
}

/** Save a plan. Returns where it went, for messages: "plans/<client>/<key>". */
export async function savePlan(client: string, plan: Plan): Promise<string> {
  const key = periodKey(plan.period);
  checkKey(key);
  await ensureClient(client);
  // A plan written anew has not been reviewed, whatever the last one was.
  await query(
    `INSERT INTO plans (client, key, doc, verdict, updated_at)
     VALUES ($1, $2, $3, NULL, now())
     ON CONFLICT (client, key)
     DO UPDATE SET doc = EXCLUDED.doc, verdict = NULL, updated_at = now()`,
    [client, key, JSON.stringify(plan)],
  );
  return `plans/${client}/${key}`;
}

export async function savePdf(client: string, key: string, pdf: Buffer): Promise<string> {
  const blob = planPdfKey(checkClient(client), checkKey(key));
  await (await blobStore()).put(blob, pdf, { contentType: "application/pdf" });
  await query(`UPDATE plans SET pdf_at = now() WHERE client = $1 AND key = $2`, [client, key]);
  return blob;
}

/** The plan's PDF as last rendered, or null if it never was. */
export async function loadPdf(client: string, key: string): Promise<Buffer | null> {
  return (await blobStore()).get(planPdfKey(checkClient(client), checkKey(key)));
}

/** Whether the PDF is older than the plan, i.e. someone edited the plan since. */
export async function pdfIsStale(client: string, key: string): Promise<boolean> {
  const r = await query<{ stale: boolean }>(
    `SELECT (pdf_at IS NULL OR pdf_at < updated_at) AS stale
       FROM plans WHERE client = $1 AND key = $2`,
    [checkClient(client), checkKey(key)],
  );
  return r.rows[0]?.stale ?? false;
}

/** When each of a client's plans was last written: { "2027-01": "2026-12-16T…" }. */
export async function planWrittenAt(client: string): Promise<Record<string, string>> {
  const r = await query<{ key: string; updated_at: Date }>(
    `SELECT key, updated_at FROM plans WHERE client = $1`,
    [checkClient(client)],
  );
  return Object.fromEntries(r.rows.map((x) => [x.key, x.updated_at.toISOString()]));
}

/** Spend per plan, from the ledger. */
export async function spendByPlan(client: string): Promise<Record<string, number>> {
  const r = await query<{ plan: string; usd: number }>(
    `SELECT plan, sum(cost_usd)::numeric AS usd FROM plan_ledger WHERE client = $1 GROUP BY plan`,
    [checkClient(client)],
  );
  return Object.fromEntries(r.rows.map((x) => [x.plan, Number(x.usd)]));
}

/**
 * A client added from the plans page, before they have any plan: their name
 * and what they do. Once plans exist, the latest plan's name and line are what
 * the page shows; this stays as the record of how the client was added.
 */
export type ClientInfo = { name: string; descriptor: string; added: string };

export async function readClientInfo(client: string): Promise<ClientInfo | undefined> {
  const r = await query<{ name: string | null; descriptor: string; added_at: Date | null }>(
    `SELECT name, descriptor, added_at FROM plan_clients WHERE key = $1`,
    [checkClient(client)],
  );
  const row = r.rows[0];
  if (!row?.name?.trim()) return undefined;
  return {
    name: row.name.trim(),
    descriptor: row.descriptor.trim(),
    added: row.added_at?.toISOString() ?? "",
  };
}

/** "Dr. Mehta's Clinic" → "dr-mehta-s-clinic": a key, lower case. */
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

/** Add a client. Refuses a name already taken, so nothing is overwritten. */
export async function createClient(name: string, descriptor: string): Promise<string> {
  const clean = name.trim().replace(/\s+/g, " ");
  if (!clean) throw new Error("Give the client a name.");
  const key = keyFromName(clean);
  if (!isClientKey(key)) throw new Error(`"${clean}" needs at least one letter or number in it.`);
  const r = await query(
    `INSERT INTO plan_clients (key, name, descriptor, added_at)
     VALUES ($1, $2, $3, now())
     ON CONFLICT (key) DO NOTHING`,
    [key, clean, descriptor.trim().replace(/\s+/g, " ")],
  );
  if (r.rowCount === 0) throw new Error(`There is already a client called ${key}.`);
  return key;
}

/**
 * A client who has left, removed for good: their row and everything hanging
 * off it — plans, verdicts, scopes, ledger, links — and their PDFs and uploads
 * in the blob store. Their folders in the reels repo and the studio are not
 * theirs to delete here and are left alone.
 */
export async function deleteClient(client: string): Promise<void> {
  checkClient(client);
  // Their hold and to-do rows go with them (ON DELETE CASCADE), like their plans.
  const r = await query(`DELETE FROM plan_clients WHERE key = $1`, [client]);
  if (r.rowCount === 0) throw new Error(`No client called ${client}.`);
  const store = await blobStore();
  for (const o of await store.list(planClientPrefix(client)).catch(() => [])) {
    await store.delete(o.key);
  }
}

/**
 * Clients left out of a month's batch: a client who pauses for a month and
 * comes back the next. As { "2027-01": ["kreo-health"] }. A skip holds for
 * that month only, and only for writing every missing plan at once (the page's
 * top button, `plan next all`): the client's own Write button still works.
 */
export async function readSkipped(): Promise<Record<string, string[]>> {
  const r = await query<{ month: string; clients: string[] }>(
    `SELECT month, clients FROM plan_skipped ORDER BY month`,
  );
  const out: Record<string, string[]> = {};
  for (const row of r.rows) {
    const list = row.clients.filter(isClientKey);
    if (list.length) out[row.month] = [...new Set(list)].sort();
  }
  return out;
}

export async function skippedFor(month: string): Promise<string[]> {
  return (await readSkipped())[month] ?? [];
}

/** Replace a month's skipped clients. An empty list removes the month. */
export async function setSkipped(month: string, clients: string[]): Promise<string[]> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error(`"${month}" is not a month (YYYY-MM).`);
  const known = new Set(await listClients());
  for (const c of clients) {
    if (!isClientKey(c) || !known.has(c)) throw new Error(`"${c}" is not a client.`);
  }
  const list = [...new Set(clients)].sort();
  await tx(async (c) => {
    if (list.length) {
      await c.query(
        `INSERT INTO plan_skipped (month, clients) VALUES ($1, $2)
         ON CONFLICT (month) DO UPDATE SET clients = EXCLUDED.clients`,
        [month, list],
      );
    } else {
      await c.query(`DELETE FROM plan_skipped WHERE month = $1`, [month]);
    }
  });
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

/**
 * Clients on hold: not paid for the month or the next, so nothing is written
 * for them and their tasks leave the to-do until they are resumed.
 * Was plans/holds.json; now plan_holds.
 */
export async function readHolds(): Promise<Record<string, Hold>> {
  const r = await query<{ client: string; since: string; reason: string }>(
    `SELECT client, to_char(since, 'YYYY-MM-DD') AS since, reason FROM plan_holds ORDER BY client`,
  );
  return Object.fromEntries(r.rows.map((x) => [x.client, { since: x.since, reason: x.reason }]));
}

export async function holdOf(client: string): Promise<Hold | null> {
  if (!isClientKey(client)) return null;
  const r = await query<{ since: string; reason: string }>(
    `SELECT to_char(since, 'YYYY-MM-DD') AS since, reason FROM plan_holds WHERE client = $1`,
    [client],
  );
  return r.rows[0] ?? null;
}

/** Put a client on hold (with a reason), or resume them (null). */
export async function setHold(client: string, hold: { reason: string } | null): Promise<Hold | null> {
  if (!isClientKey(client) || !(await listClients()).includes(client)) throw new Error(`"${client}" is not a client.`);
  if (!hold) {
    await query(`DELETE FROM plan_holds WHERE client = $1`, [client]);
    return null;
  }
  const reason = hold.reason.trim().slice(0, 300) || "Payment pending";
  // A client already on hold keeps the day it started; only the reason changes.
  await query(
    `INSERT INTO plan_holds (client, since, reason) VALUES ($1, $2, $3)
     ON CONFLICT (client) DO UPDATE SET reason = EXCLUDED.reason`,
    [client, new Date().toLocaleDateString("en-CA"), reason],
  );
  return holdOf(client);
}
