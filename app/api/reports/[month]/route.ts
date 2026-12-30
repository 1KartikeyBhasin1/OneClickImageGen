import { admit } from "@/auth/guard.ts";
import { isMonthKey } from "@/plans/dates.ts";
import { buildReport } from "@/plans/report-data.ts";
import { renderReport } from "@/plans/report-pdf.ts";

/**
 * The internal monthly report as a PDF (`/api/reports/2027-01`), from the same
 * numbers as the Reports page, as of today. Built on every request and never
 * stored: the numbers change with every tick. `?download=1` saves it.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ month: string }> }) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const { month } = await params;
  if (!isMonthKey(month)) return new Response("Not found", { status: 404 });

  try {
    const data = await buildReport(month);
    const pdf = await renderReport(data);
    const download = new URL(request.url).searchParams.get("download") === "1";
    const name = `Prometrix_Internal_Report_${month}_as_of_${data.today}.pdf`;
    return new Response(new Uint8Array(pdf), {
      headers: {
        "content-type": "application/pdf",
        "content-disposition": `${download ? "attachment" : "inline"}; filename="${name}"`,
        "cache-control": "no-store",
      },
    });
  } catch (err) {
    console.error(`[reports] ${month}:`, err);
    return new Response("The report could not be built.", { status: 500 });
  }
}
