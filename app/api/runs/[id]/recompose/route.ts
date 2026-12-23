import { admit } from "@/auth/guard.ts";
import { loadBrandAssets } from "../../../../../src/lite/lockup.ts";
import { recompose } from "../../../../../src/lite/recompose.ts";
import { isRunId, stemFromRunId } from "../../../../../src/lite/run.ts";

/**
 * Re-place the brand mark on frames that are already drawn.
 *
 * No model call and no spend: it reads the raw frame kept beside each finished
 * one and composites again. This is the loop for anything to do with the mark —
 * drop a new file into `brand/`, re-place, look, repeat. It does nothing for
 * the type, which the image model drew into the picture itself.
 *
 * It is awaited, unlike a render. Compositing a set is seconds.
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

  try {
    const assets = await loadBrandAssets({ brand: stemFromRunId(id) });
    const { done, skipped } = await recompose({ runId: id, assets });
    if (done.length === 0) {
      return Response.json(
        {
          error:
            "Nothing to re-place. Frames drawn before raw copies were kept have only " +
            "the finished image, so there is no clean picture to put the mark back on.",
          skipped,
        },
        { status: 409 },
      );
    }
    return Response.json({ done, skipped, notes: assets.notes });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}
