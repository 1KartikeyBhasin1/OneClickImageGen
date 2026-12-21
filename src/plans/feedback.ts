import { appendFile, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { clientDir, listClients, planPath, verdictPath } from "./store.ts";
import type { Plan } from "./schema.ts";

/**
 * What the account lead thought of each plan, and what it teaches the next.
 *
 * A plan is approved or rejected, and a rejection says why. Two things come
 * of that:
 *
 *   - the rejected plan is rewritten at once, with the reason in front of
 *     the writer and the rejected version beside it;
 *   - every verdict is kept, so every later plan is written knowing what
 *     this person approves and what they send back, for this client and, more
 *     faintly, for every client.
 *
 * On disk, beside the plans:
 *
 *   plans/<client>/feedback.jsonl         every verdict, oldest first. Plain
 *                                         JSON lines: edit or delete one by
 *                                         hand and the next plan forgets it.
 *   plans/<client>/<month>.verdict.json   the current plan's verdict. Gone
 *                                         when the plan is rewritten, since a
 *                                         new plan has not been reviewed.
 *   plans/<client>/rejected/              each rejected plan as it was, so a
 *                                         rejection can be read back later.
 */

export type Verdict = "approved" | "rejected";

export type FeedbackEntry = {
  at: string;
  plan: string;
  verdict: Verdict;
  /** Why, in the reviewer's words. Required for a rejection. */
  reason: string;
  /** Which version was judged, so the entry reads on its own later. */
  headline: string;
};

export type PlanStatus = { verdict: Verdict; at: string; reason: string } | null;

function feedbackFile(client: string): string {
  return path.join(clientDir(client), "feedback.jsonl");
}

/** The verdict on the plan as it stands, or null if no one has reviewed it. */
export async function planStatus(client: string, key: string): Promise<PlanStatus> {
  try {
    return JSON.parse(await readFile(verdictPath(client, key), "utf8")) as PlanStatus;
  } catch {
    return null;
  }
}

export async function recordVerdict(opts: {
  client: string;
  key: string;
  plan: Plan;
  verdict: Verdict;
  reason?: string;
}): Promise<FeedbackEntry> {
  const reason = opts.reason?.trim() ?? "";
  if (opts.verdict === "rejected" && !reason) {
    throw new Error("A rejection needs a reason: it is what the rewrite and every later plan learn from.");
  }
  const entry: FeedbackEntry = {
    at: new Date().toISOString(),
    plan: opts.key,
    verdict: opts.verdict,
    reason,
    headline: opts.plan.creative.headline,
  };
  await appendFile(feedbackFile(opts.client), JSON.stringify(entry) + "\n");
  await writeFile(
    verdictPath(opts.client, opts.key),
    JSON.stringify({ verdict: entry.verdict, at: entry.at, reason }, null, 2) + "\n",
  );
  if (opts.verdict === "rejected") {
    const dir = path.join(clientDir(opts.client), "rejected");
    await mkdir(dir, { recursive: true });
    const stamp = entry.at.replace(/[:.]/g, "-");
    await copyFile(planPath(opts.client, opts.key, "json"), path.join(dir, `${opts.key}.${stamp}.json`));
  }
  return entry;
}

export async function feedbackFor(client: string): Promise<FeedbackEntry[]> {
  const raw = await readFile(feedbackFile(client), "utf8").catch(() => "");
  return raw
    .split("\n")
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as FeedbackEntry];
      } catch {
        return [];
      }
    });
}

/** How much of the record goes into a prompt. */
const OWN = 20;
const OTHERS = 12;

/**
 * The reviewer's record, as the writer reads it: this client's verdicts in
 * full, then other clients' rejections, which are about the reviewer's taste
 * in plans as much as about those clients.
 */
export async function feedbackContext(client: string, except?: string): Promise<string | undefined> {
  // `except` drops this client's verdict on one plan. Nothing in the app asks
  // for that — when a rejected plan is rewritten, the reason is exactly what
  // the writer needs. The benchmark asks for it, because scoring a plan while
  // its own rejection is in front of you measures reading, not judgement.
  const own = (await feedbackFor(client)).filter((f) => f.plan !== except).slice(-OWN);
  const others: (FeedbackEntry & { client: string })[] = [];
  for (const c of await listClients()) {
    if (c === client) continue;
    for (const f of await feedbackFor(c)) {
      if (f.verdict === "rejected") others.push({ ...f, client: c });
    }
  }
  others.sort((a, b) => a.at.localeCompare(b.at));
  const recent = others.slice(-OTHERS);
  if (own.length === 0 && recent.length === 0) return undefined;

  const line = (f: FeedbackEntry) =>
    `- ${f.plan} "${f.headline}": ${f.verdict.toUpperCase()}${f.reason ? ` — ${f.reason}` : ""}`;
  const parts: string[] = [];
  if (own.length) {
    parts.push(`This client's plans, as the account lead judged them, oldest first:\n${own.map(line).join("\n")}`);
  }
  if (recent.length) {
    parts.push(
      `Plans for other clients the account lead sent back. Take from these what is about how a plan ` +
        `should be written; ignore what is only about that client:\n` +
        recent.map((f) => `- ${f.client}, ${line(f).slice(2)}`).join("\n"),
    );
  }
  return parts.join("\n\n");
}
