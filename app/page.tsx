import Link from "next/link";
import { addMonths, formatWhen, monthName, monthOf, toIso, weeksOfMonth } from "@/plans/dates.ts";
import { feedbackFor, planStatus } from "@/plans/feedback.ts";
import { readScope, scopeMonths, scopeSummary } from "@/plans/scope.ts";
import { listLibrary, readSources } from "@/plans/sources.ts";
import type { Plan } from "@/plans/schema.ts";
import {
  listClients,
  listPlans,
  loadPlan,
  planWrittenAt,
  readClientInfo,
  readHolds,
  readSkipped,
  spendByPlan,
} from "@/plans/store.ts";
import PlansBoard, { type ClientRow, type PlanSummary } from "./PlansBoard.tsx";
import PlansTop from "./PlansTop.tsx";
import AuthBoot from "./AuthBoot.tsx";
import { admitPage } from "@/auth/guard.ts";

/**
 * The front of the studio on this branch: every client's monthly plan.
 *
 * Image generation is paused here, so the work is the plan document: one
 * PDF per client per month, written from the plans before it (the weekly
 * plans sent until December 2026 among them, listed as history), reviewed
 * here, and rewritten when it is sent back. The image studio is still at
 * /studio for ideas-only runs.
 *
 * Nothing is cached: the plans change when someone edits one or writes next
 * month.
 */
export const dynamic = "force-dynamic";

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
  // Before any data is read: the plans are client material.
  if (!(await admitPage())) return <AuthBoot />;

  const [clients, skipped, holds] = await Promise.all([listClients(), readSkipped(), readHolds()]);
  const rows: ClientRow[] = [];
  for (const key of clients) {
    const [keys, spend, feedback, sources, uploaded, info, scoped, written] = await Promise.all([
      listPlans(key),
      spendByPlan(key),
      feedbackFor(key),
      readSources(key),
      listLibrary(key),
      readClientInfo(key),
      scopeMonths(key),
      planWrittenAt(key),
    ]);
    const scopes: ClientRow["scopes"] = {};
    for (const m of scoped) {
      const sc = await readScope(key, m);
      if (sc) scopes[m] = { summary: scopeSummary(sc), saved: sc.saved };
    }
    const plans = await Promise.all(
      keys.map(async (k): Promise<(PlanSummary & { name: string; descriptor: string }) | null> => {
        try {
          const p = await loadPlan(key, k);
          return {
            key: k,
            kind: p.period.kind,
            // Plans are monthly now: an older weekly plan is listed under its month too.
            label: monthName(monthOf(p.period.start)),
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
            writtenAt: written[k] ?? "",
            gaps: p.gaps ?? [],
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
      name: latest?.name ?? info?.name ?? key,
      descriptor: latest?.descriptor ?? info?.descriptor ?? "",
      plans: good.map(({ name: _n, descriptor: _d, ...summary }) => summary),
      verdicts: feedback.length,
      broken: keys.length - good.length,
      spentUsd: Object.values(spend).reduce((a, b) => a + b, 0),
      sources: sources.folders.length + uploaded.length + sources.studio.length,
      scopes,
      hold: holds[key] ?? null,
    });
  }

  const nextMonth = addMonths(monthOf(toIso(new Date())), 1);

  return (
    <div className="pl">
      <PlansTop active="plans" />

      <main className="pl-main">
        <PlansBoard clients={rows} defaultMonth={nextMonth} skipped={skipped} />
      </main>
    </div>
  );
}
