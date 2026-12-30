import { admit } from "@/auth/guard.ts";
import { mark } from "../../../../../src/lite/verdicts.ts";
import { dominantLine } from "../../../../../src/lite/pipeline.ts";
import { isRunId, loadCampaign, stemFromRunId } from "../../../../../src/lite/run.ts";

/**
 * What you thought of a frame, appended to this client's feedback
 * (`brands.feedback_md`).
 *
 * Later runs for the same brand read it back, which is the whole point: a
 * verdict is only worth recording if the next set is made knowing it. The
 * reason matters more than the verdict — "bad" alone teaches the next run
 * almost nothing — so the UI asks for one, and so does this.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const { id } = await params;
  if (!isRunId(id)) {
    return Response.json({ error: "That is not a run id." }, { status: 400 });
  }

  const body = (await request.json().catch(() => ({}))) as {
    slug?: string;
    verdict?: string;
    note?: string;
  };
  if (body.verdict !== "good" && body.verdict !== "bad") {
    return Response.json({ error: "A verdict is good or bad." }, { status: 400 });
  }

  const campaign = await loadCampaign(id).catch(() => null);
  const creative = campaign?.creatives.find((c) => c.id === body.slug);
  if (!creative) {
    return Response.json(
      { error: `This run has no frame called "${body.slug}".` },
      { status: 404 },
    );
  }

  const file = await mark({
    stem: stemFromRunId(id),
    runId: id,
    slug: creative.id,
    verdict: body.verdict,
    note: body.note?.trim() || undefined,
    line: dominantLine(creative),
    treatment: creative.treatment,
    subject: creative.subject,
    aspect: creative.aspect,
  });

  return Response.json({ file, verdict: body.verdict });
}
