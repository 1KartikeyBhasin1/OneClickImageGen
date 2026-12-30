import { addMonths } from "@/plans/dates.ts";
import { buildReport } from "@/plans/report-data.ts";
import PlansTop from "../PlansTop.tsx";
import AuthBoot from "../AuthBoot.tsx";
import { admitPage } from "@/auth/guard.ts";
import ReportsBoard from "./ReportsBoard.tsx";

/**
 * The internal monthly report: for each client, how their month is going,
 * from the to-do (src/plans/report.ts). For the team, not for clients.
 * Nothing is stored and nothing calls a model, so opening it costs nothing.
 * The same numbers print as a PDF from /api/reports/<month>.
 */
export const dynamic = "force-dynamic";

export default async function ReportsPage({ searchParams }: { searchParams: Promise<{ month?: string | string[] }> }) {
  // Before any data is read: the plans are client material.
  if (!(await admitPage())) return <AuthBoot />;

  const asked = (await searchParams).month;
  const { month, months, today, rows } = await buildReport(typeof asked === "string" ? asked : null);

  return (
    <div className="pl">
      <PlansTop active="reports" />
      <main className="pl-main">
        <ReportsBoard
          rows={rows}
          month={month}
          prev={addMonths(month, -1)}
          next={addMonths(month, 1)}
          months={months}
          today={today}
        />
      </main>
    </div>
  );
}
