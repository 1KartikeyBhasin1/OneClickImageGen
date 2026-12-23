import { admit } from "@/auth/guard.ts";
import { readFile } from "node:fs/promises";
import { cadence } from "@/plans/dates.ts";
import { renderPlan } from "@/plans/render.ts";
import { isClientKey, isPlanKey, loadPlan, pdfIsStale, planPath, savePdf } from "@/plans/store.ts";

/**
 * One plan's PDF: a month (`2027-01`) or one of the older weeks
 * (`2026-12-14`). Re-rendered on the way out if its JSON was edited since,
 * so what is opened is always what is on disk. `?download=1` saves it
 * instead of opening it.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ client: string; key: string }> },
) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const { client, key } = await params;
  if (!isClientKey(client) || !isPlanKey(key)) {
    return new Response("Not found", { status: 404 });
  }

  try {
    const plan = await loadPlan(client, key);
    if (await pdfIsStale(client, key)) {
      await savePdf(client, key, await renderPlan(plan));
    }
    const pdf = await readFile(planPath(client, key, "pdf"));
    const name = `${plan.client.name.replace(/[^A-Za-z0-9]+/g, "")}_${cadence(plan.period)}_Plan_${key}.pdf`;
    const download = new URL(request.url).searchParams.get("download") === "1";
    return new Response(new Uint8Array(pdf), {
      headers: {
        "content-type": "application/pdf",
        "content-disposition": `${download ? "attachment" : "inline"}; filename="${name}"`,
        "cache-control": "no-store",
      },
    });
  } catch (err) {
    const missing = (err as NodeJS.ErrnoException)?.code === "ENOENT";
    return new Response(
      missing ? `No plan for ${client} ${key}.` : err instanceof Error ? err.message : "Not found",
      { status: 404 },
    );
  }
}
