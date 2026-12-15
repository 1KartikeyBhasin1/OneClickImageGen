import { readFile } from "node:fs/promises";
import path from "node:path";
import Link from "next/link";
import { addMonths, formatWhen, monthOf, periodShort, toIso, weeksOfMonth } from "@/plans/dates.ts";
import { feedbackFor, planStatus } from "@/plans/feedback.ts";
import { profileIsFilled, readProfile } from "@/plans/profile.ts";
import { listLibrary, readSources } from "@/plans/sources.ts";
import { loadAgency } from "@/plans/render.ts";
import type { Plan } from "@/plans/schema.ts";
import { clientDir, listClients, listPlans, loadPlan } from "@/plans/store.ts";
import PlansBoard, { type ClientRow, type PlanSummary } from "./PlansBoard.tsx";

/**
 * The front of the studio on this branch: every client's monthly plan.
 *
 * Image generation is paused here, so the work is the plan document: one
 * PDF per client per month, written from the plans before it (the weekly
 * plans sent until December 2026 among them, listed as history), reviewed
 * here, and rewritten when it is sent back. The image studio is still at
 * /studio for ideas-only runs.
 *
 * Nothing is cached: the plans are files, and they change when someone edits
 * one by hand or writes next month.
 */
export const dynamic = "force-dynamic";

/** Spend per plan, from the ledger beside the plans. Older lines name a week. */
async function spendByPlan(client: string): Promise<Record<string, number>> {
  const raw = await readFile(path.join(clientDir(client), "ledger.jsonl"), "utf8").catch(() => "");
  const out: Record<string, number> = {};
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const l = JSON.parse(line) as { plan?: string; week?: string; costUsd?: number };
      const key = l.plan ?? l.week ?? "";
      out[key] = (out[key] ?? 0) + (l.costUsd ?? 0);
    } catch {
      // A torn line costs its own entry, not the page.
    }
  }
  return out;
}

/** The month's weeks as the card shows them: dates, theme, how much goes out. */
function weekSummary(p: Plan): PlanSummary["weeks"] {
  if (p.period.kind !== "month") return [];
  const month = monthOf(p.period.start);
  const weeks = p.weeks.length ? p.weeks : weeksOfMonth(month).map((w) => ({ ...w, theme: "" }));
  return weeks.map((w) => ({
    range: formatWhen({ dates: [w.start, w.end], range: true, time: null }, month),
    theme: w.theme,
    count: p.assets.filter((a) => {
      const d = [...a.when.dates].sort()[0]!;
      return d >= w.start && d <= w.end;
    }).length,
  }));
}

export default async function Home() {
  const [clients, agency] = await Promise.all([listClients(), loadAgency()]);
  const rows: ClientRow[] = [];
  for (const key of clients) {
    const [keys, spend, feedback, profile, sources, uploaded] = await Promise.all([
      listPlans(key),
      spendByPlan(key),
      feedbackFor(key),
      readProfile(key),
      readSources(key),
      listLibrary(key),
    ]);
    const plans = await Promise.all(
      keys.map(async (k): Promise<(PlanSummary & { name: string; descriptor: string }) | null> => {
        try {
          const p = await loadPlan(key, k);
          return {
            key: k,
            kind: p.period.kind,
            label: periodShort(p.period),
            number: p.period.number,
            headline: p.creative.headline,
            subline: p.creative.subline,
            campaign: p.campaign.line,
            focus: p.campaign.focus,
            objective: p.objective,
            assets: p.assets.length,
            weeks: weekSummary(p),
            channels: p.channels.map((c) => ({ name: c.tileName, summary: c.summary })),
            status: await planStatus(key, k),
            rejections: feedback.filter((f) => f.plan === k && f.verdict === "rejected").length,
            spentUsd: spend[k] ?? 0,
            name: p.client.name,
            descriptor: p.client.descriptor,
          };
        } catch {
          return null;
        }
      }),
    );
    const good = plans.filter((p): p is NonNullable<typeof p> => p !== null);
    const latest = good[good.length - 1];
    rows.push({
      key,
      name: latest?.name ?? key,
      descriptor: latest?.descriptor ?? "",
      plans: good.map(({ name: _n, descriptor: _d, ...summary }) => summary),
      verdicts: feedback.length,
      broken: keys.length - good.length,
      spentUsd: Object.values(spend).reduce((a, b) => a + b, 0),
      profile: profile === undefined ? "missing" : profileIsFilled(profile) ? "filled" : "empty",
      sources: sources.folders.length + uploaded.length,
    });
  }

  const nextMonth = addMonths(monthOf(toIso(new Date())), 1);

  return (
    <div className="pl">
      <header className="pl-top">
        <div className="pl-top-inner">
          <div className="pl-brand">
            <span className="pl-mark">{agency.wordmark}</span>
            <span className="pl-mark-suffix">{agency.wordmarkSuffix}</span>
            <span className="pl-brand-sep" aria-hidden="true" />
            <span className="pl-brand-title">Monthly plans</span>
          </div>
          <nav className="pl-nav">
            <Link href="/studio">Image studio</Link>
          </nav>
        </div>
      </header>

      <main className="pl-main">
        {rows.length === 0 ? (
          <section className="pl-empty">
            <h1>No clients yet</h1>
            <p>
              A client joins with one earlier plan. Import their last plan PDF to start their record:
            </p>
            <code>npm run plan -- import their-plan.pdf --client name</code>
          </section>
        ) : (
          <PlansBoard clients={rows} defaultMonth={nextMonth} />
        )}
      </main>
    </div>
  );
}
