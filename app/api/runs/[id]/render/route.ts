import { admit } from "@/auth/guard.ts";
import { IMAGES_PAUSED, ImagesPausedError } from "../../../../../src/config.ts";
import { isQuality } from "../../../../../src/lite/cost.ts";
import {
  isRunId,
  markFailed,
  renderExisting,
  renderedFrames,
} from "../../../../../src/lite/run.ts";

/**
 * Draw the prompts this run already wrote.
 *
 * The expensive half, asked for by name. Same contract as POST /api/runs: it
 * starts the work and answers, because a set of frames takes minutes. The
 * guard against paying twice for the same pictures runs here, before the
 * answer, so "you already have these" comes back as a refusal the person can
 * read rather than as a failed run they have to go and look at.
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

  // Paused on this branch: refused here, because the render runs in
  // the background and would only fail where nobody is looking.
  if (IMAGES_PAUSED) {
    return Response.json({ error: new ImagesPausedError().message }, { status: 409 });
  }
  const body = (await request.json().catch(() => ({}))) as {
    quality?: string;
    again?: boolean;
  };
  const quality = body.quality ?? "high";
  if (!isQuality(quality)) {
    return Response.json({ error: `"${quality}" is not a quality.` }, { status: 400 });
  }

  const done = await renderedFrames(id);
  if (done.length > 0 && !body.again) {
    return Response.json(
      {
        error:
          `This run already has ${done.length} drawn frame${done.length === 1 ? "" : "s"}. ` +
          "Drawing again bills for the same pictures. To change one frame, tweak it " +
          "instead of drawing the whole set again.",
        drawn: done,
      },
      { status: 409 },
    );
  }

  void renderExisting({ runId: id, quality, again: body.again }).catch(
    (err: unknown) =>
      markFailed(id, err instanceof Error ? err.message : String(err)),
  );

  return Response.json({ started: true }, { status: 202 });
}
