import { query, tx } from "../db/client.ts";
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
 * In Postgres:
 *
 *   plan_feedback     every verdict, oldest first. Delete a row and the next
 *                     plan forgets it.
 *   plans.verdict     the current plan's verdict. Cleared when the plan is
 *                     rewritten, since a new plan has not been reviewed.
 *   plan_rejections   each rejected plan as it was, with its reason, so a
 *                     rejection can be read back later.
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

/** The verdict on the plan as it stands, or null if no one has reviewed it. */
export async function planStatus(client: string, key: string): Promise<PlanStatus> {
  const r = await query<{ verdict: PlanStatus }>(
    `SELECT verdict FROM plans WHERE client = $1 AND key = $2`,
    [client, key],
  );
  return r.rows[0]?.verdict ?? null;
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
  await tx(async (c) => {
    await c.query(
      `INSERT INTO plan_feedback (client, at, plan, verdict, reason, headline)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [opts.client, entry.at, entry.plan, entry.verdict, entry.reason, entry.headline],
    );
    await c.query(`UPDATE plans SET verdict = $3 WHERE client = $1 AND key = $2`, [
      opts.client,
      opts.key,
      JSON.stringify({ verdict: entry.verdict, at: entry.at, reason }),
    ]);
    if (opts.verdict === "rejected") {
      // The version as stored, not as passed in: that is what was judged.
      await c.query(
        `INSERT INTO plan_rejections (client, plan, at, reason, doc)
         SELECT client, key, $3, $4, doc FROM plans WHERE client = $1 AND key = $2
         ON CONFLICT DO NOTHING`,
        [opts.client, opts.key, entry.at, reason],
      );
    }
  });
  return entry;
}

type FeedbackRow = { at: Date; plan: string; verdict: Verdict; reason: string; headline: string };
const toEntry = (r: FeedbackRow): FeedbackEntry => ({
  at: r.at.toISOString(),
  plan: r.plan,
  verdict: r.verdict,
  reason: r.reason,
  headline: r.headline,
});

export async function feedbackFor(client: string): Promise<FeedbackEntry[]> {
  const r = await query<FeedbackRow>(
    `SELECT at, plan, verdict, reason, headline FROM plan_feedback WHERE client = $1 ORDER BY at, id`,
    [client],
  );
  return r.rows.map(toEntry);
}

/** How much of the record goes into a prompt. */
const OWN = 20;
const OTHERS = 12;

/**
 * The reviewer's record, as the writer reads it: this client's verdicts in
 * full, then other clients' rejections, which are about the reviewer's taste
 * in plans as much as about those clients.
 */
export async function feedbackContext(client: string): Promise<string | undefined> {
  const own = (await feedbackFor(client)).slice(-OWN);
  const r = await query<FeedbackRow & { client: string }>(
    `SELECT * FROM (
       SELECT client, at, plan, verdict, reason, headline, id FROM plan_feedback
        WHERE client <> $1 AND verdict = 'rejected'
        ORDER BY at DESC, id DESC LIMIT $2
     ) t ORDER BY at, id`,
    [client, OTHERS],
  );
  const recent = r.rows.map((x) => ({ ...toEntry(x), client: x.client }));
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
