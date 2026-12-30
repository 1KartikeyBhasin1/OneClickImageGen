import { admit } from "@/auth/guard.ts";
import { generatePlan } from "@/plans/generate.ts";
import { addMonths, isMonthKey, monthName, monthOf, toIso } from "@/plans/dates.ts";
import { renderPlan } from "@/plans/render.ts";
import { isClientKey, listClients, listPlans, savePdf } from "@/plans/store.ts";

/**
 * Write one client's plan for a month, then render it.
 *
 * Awaited rather than started and polled: it is one Claude call and a PDF,
 * a few minutes for a month of briefs, and the page shows one client at a
 * time working. "All clients" is the page calling this once per client,
 * which keeps a failure on one client from costing the others.
 */
export const maxDuration = 900;

export async function POST(request: Request) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const body = (await request.json().catch(() => null)) as {
    client?: unknown;
    month?: unknown;
    note?: unknown;
    again?: unknown;
  } | null;

  const client = typeof body?.client === "string" ? body.client : "";
  if (!isClientKey(client) || !(await listClients()).includes(client)) {
    return Response.json({ error: `No client called "${client}".` }, { status: 404 });
  }

  const asked = typeof body?.month === "string" && isMonthKey(body.month) ? body.month : null;
  const month = asked ?? addMonths(monthOf(toIso(new Date())), 1);
  const note = typeof body?.note === "string" ? body.note.trim().slice(0, 4000) : "";

  // A plan already written for that month cost money and may have been
  // edited by hand since. Replacing it is allowed, but only when asked for.
  if ((await listPlans(client)).includes(month) && body?.again !== true) {
    return Response.json(
      { error: `There is already a plan for ${monthName(month)}. Ask again to replace it.`, exists: true },
      { status: 409 },
    );
  }

  try {
    const g = await generatePlan({ client, month, note: note || undefined });
    await savePdf(client, month, await renderPlan(g.plan));
    return Response.json({
      client,
      month,
      headline: g.plan.creative.headline,
      assets: g.plan.assets.length,
      costUsd: g.usage.costUsd,
      problems: g.problems,
    });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}
