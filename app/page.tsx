import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import Link from "next/link";
import { addMonths, formatWhen, monthName, monthOf, toIso, weeksOfMonth } from "@/plans/dates.ts";
import { feedbackFor, planStatus } from "@/plans/feedback.ts";
import { readScope, scopeMonths, scopeSummary } from "@/plans/scope.ts";
import { listLibrary, readSources } from "@/plans/sources.ts";
import type { Plan } from "@/plans/schema.ts";
import { clientDir, listClients, listPlans, loadPlan, planPath, readClientInfo, readSkipped } from "@/plans/store.ts";
import PlansBoard, { type ClientRow, type PlanSummary } from "./PlansBoard.tsx";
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
  // Before any data is read: the plans are client material.
  if (!(await admitPage())) return <AuthBoot />;

  const [clients, skipped] = await Promise.all([listClients(), readSkipped()]);
  const rows: ClientRow[] = [];
  for (const key of clients) {
    const [keys, spend, feedback, sources, uploaded, info, scoped] = await Promise.all([
      listPlans(key),
      spendByPlan(key),
      feedbackFor(key),
      readSources(key),
      listLibrary(key),
      readClientInfo(key),
      scopeMonths(key),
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
            writtenAt: (await stat(planPath(key, k, "json")).catch(() => null))?.mtime.toISOString() ?? "",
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
    });
  }

  const nextMonth = addMonths(monthOf(toIso(new Date())), 1);

  return (
    <div className="pl">
      <header className="pl-top">
        <div className="pl-top-inner">
          <div className="pl-brand">
            <span className="pl-logo" role="img" aria-label="Prometrix">
              <span className="pl-logo-pro">Pro</span>
              <span className="pl-logo-teal">met</span>
              <span className="pl-logo-bars" aria-hidden="true">
                <i />
                <i />
                <i />
                <i />
              </span>
              <span className="pl-logo-teal">rix</span>
            </span>
            <span className="pl-brand-sep" aria-hidden="true" />
            <span className="pl-brand-title">Monthly plans</span>
          </div>
          <nav className="pl-nav">
            <Link href="/studio">Image studio</Link>
          </nav>
        </div>
      </header>

      <main className="pl-main">
        <PlansBoard clients={rows} defaultMonth={nextMonth} skipped={skipped} />
      </main>
    </div>
  );
}
