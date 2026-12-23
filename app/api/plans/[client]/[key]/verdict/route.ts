import { admit } from "@/auth/guard.ts";
import { isMonthKey } from "@/plans/dates.ts";
import { recordVerdict } from "@/plans/feedback.ts";
import { generatePlan } from "@/plans/generate.ts";
import { renderPlan } from "@/plans/render.ts";
import { isClientKey, listPlans, loadPlan, savePdf } from "@/plans/store.ts";

/**
 * Approve a month's plan, or reject it with a reason and have it rewritten.
 *
 * Both are recorded (feedback.ts), and the record goes into every plan
 * written after, which is how the writer learns the reviewer's taste. A
 * rejection then rewrites the plan straight away — one Claude call, a few
 * minutes — with the reason and the rejected version in front of it; the
 * new version comes back unreviewed.
 */
export const maxDuration = 900;

export async function POST(
  request: Request,
  { params }: { params: Promise<{ client: string; key: string }> },
) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const { client, key } = await params;
  if (!isClientKey(client) || !isMonthKey(key) || !(await listPlans(client)).includes(key)) {
    return Response.json({ error: `No monthly plan for ${client} ${key}.` }, { status: 404 });
  }
  const body = (await request.json().catch(() => null)) as { verdict?: unknown; reason?: unknown } | null;
  const verdict = body?.verdict === "approved" || body?.verdict === "rejected" ? body.verdict : null;
  const reason = typeof body?.reason === "string" ? body.reason.trim().slice(0, 4000) : "";
  if (!verdict) return Response.json({ error: "verdict is approved or rejected." }, { status: 400 });
  if (verdict === "rejected" && !reason) {
    return Response.json({ error: "Say why it is rejected: the rewrite works from the reason." }, { status: 400 });
  }

  try {
    const plan = await loadPlan(client, key);
    await recordVerdict({ client, key, plan, verdict, reason });
    if (verdict === "approved") return Response.json({ verdict });

    const g = await generatePlan({ client, month: key, rejected: { plan, reason } });
    await savePdf(client, key, await renderPlan(g.plan));
    return Response.json({
      verdict,
      rewritten: true,
      headline: g.plan.creative.headline,
      assets: g.plan.assets.length,
      costUsd: g.usage.costUsd,
      problems: g.problems,
    });
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
