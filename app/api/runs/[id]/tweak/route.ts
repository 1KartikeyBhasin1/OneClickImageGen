import { admit } from "@/auth/guard.ts";
import { IMAGES_PAUSED, ImagesPausedError } from "../../../../../src/config.ts";
import { isQuality } from "../../../../../src/lite/cost.ts";
import { isRunId, readStatus } from "../../../../../src/lite/run.ts";
import { revertFrame, tweakFrame } from "../../../../../src/lite/tweak.ts";

/**
 * Change one frame of a finished run, or put the last change back.
 *
 * Awaited, unlike `render`, which hands back a 202 and lets the page poll. A
 * render is a batch the person walks away from; a change is one frame they are
 * looking at, and the page stops polling once a run is done — so a backgrounded
 * change would land silently on a page with no reason to look again.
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

  if (IMAGES_PAUSED) {
    return Response.json({ error: new ImagesPausedError().message }, { status: 409 });
  }

  const body = (await request.json().catch(() => null)) as {
    slug?: unknown;
    note?: unknown;
    quality?: unknown;
  } | null;

  if (typeof body?.slug !== "string" || typeof body.note !== "string") {
    return Response.json(
      { error: "Say which frame, and what to change." },
      { status: 400 },
    );
  }

  // The run's own quality unless asked otherwise: a correction drawn cheaper
  // than the frame it replaces is a different-looking frame, which is the one
  // thing a correction must not be.
  const status = await readStatus(id);
  const asked = typeof body.quality === "string" ? body.quality : undefined;
  const quality =
    asked && isQuality(asked) ? asked : (status?.request.quality ?? "high");

  try {
    return Response.json(await tweakFrame({ runId: id, slug: body.slug, note: body.note, quality }));
  } catch (err) {
    // Every refusal this can produce is a sentence written for the person
    // asking: an unknown frame, a note too long, no raw copy kept, the budget.
    const message = err instanceof Error ? err.message : String(err);
    return Response.json({ error: message }, { status: 400 });
  }
}

/** Undo the last change to one frame. Free, and no model call. */
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const { id } = await params;
  if (!isRunId(id)) {
    return Response.json({ error: "That is not a run id." }, { status: 400 });
  }

  const slug = new URL(request.url).searchParams.get("slug");
  if (!slug) {
    return Response.json({ error: "Say which frame." }, { status: 400 });
  }

  try {
    return Response.json(await revertFrame({ runId: id, slug }));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return Response.json({ error: message }, { status: 400 });
  }
}
