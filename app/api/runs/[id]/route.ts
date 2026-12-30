import { admit } from "@/auth/guard.ts";
import { runCost } from "../../../../src/run/store.ts";
import {
  isRunId,
  loadCampaign,
  readStatus,
  renderedFrames,
} from "../../../../src/lite/run.ts";
import { listTweaks } from "../../../../src/lite/tweak.ts";

/**
 * Everything the run page needs, in one poll: where the run has got to, the
 * campaign if the thinking is done, which frames are on disk, what it has cost.
 *
 * The frame count comes off the directory rather than from the renderer,
 * because the renderer is in another process's event loop by the time anyone is
 * watching. A finished `.png` is the only honest evidence that a frame exists.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await admit(request);
  if (user instanceof Response) return user;

  const { id } = await params;
  if (!isRunId(id)) {
    return Response.json({ error: "That is not a run id." }, { status: 400 });
  }

  const status = await readStatus(id);
  const campaign = await loadCampaign(id).catch(() => null);
  if (!status && !campaign) {
    return Response.json({ error: `No run called ${id}.` }, { status: 404 });
  }

  const cost = await runCost(id);
  return Response.json(
    {
      runId: id,
      status,
      campaign,
      images: await renderedFrames(id),
      tweaks: await listTweaks(id),
      cost,
    },
    { headers: { "cache-control": "no-store" } },
  );
}
