import { notFound } from "next/navigation";
import { runCost } from "@/run/store.ts";
import {
  isRunId,
  loadCampaign,
  readStatus,
  renderedFrames,
} from "@/lite/run.ts";
import { LITE_BUDGET, QUALITY_COST, REFERENCE_COST } from "@/lite/cost.ts";
import { listTweaks, TWEAK_LIMIT } from "@/lite/tweak.ts";
import { USD_INR } from "@/lite/money.ts";
import { hasStandingLook } from "@/lite/references.ts";
import { stemFromRunId } from "@/run/store.ts";
import RunView from "./RunView.tsx";
import PlansTop from "../../PlansTop.tsx";
import AuthBoot from "../../AuthBoot.tsx";
import { admitPage } from "@/auth/guard.ts";

/**
 * One run.
 *
 * Rendered on the server first so the page is complete on arrival — a run that
 * finished last week should not need a round of polling to show itself — and
 * then handed to the client view, which keeps watching while there is anything
 * left to watch.
 */
export const dynamic = "force-dynamic";

export default async function RunPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  if (!(await admitPage())) return <AuthBoot />;

  const { id } = await params;
  if (!isRunId(id)) notFound();

  const status = await readStatus(id);
  const campaign = await loadCampaign(id).catch(() => null);
  if (!status && !campaign) notFound();

  // What a later draw would actually attach: whatever this run asked for, plus
  // the standing look, which applies whether or not anybody picked it. Counted
  // here rather than in the browser so the price on the button is the price.
  const handles = status?.request.references ?? [];
  const attached =
    handles.length + ((await hasStandingLook(stemFromRunId(id))) ? 1 : 0);

  return (
    <div className="st">
    <PlansTop active="studio" />
    <RunView
      runId={id}
      initial={{
        status,
        campaign,
        images: await renderedFrames(id),
        tweaks: await listTweaks(id),
        cost: await runCost(id),
      }}
      qualityCost={QUALITY_COST}
      budget={LITE_BUDGET}
      referenceCost={REFERENCE_COST}
      rate={USD_INR}
      attached={attached}
      noteLimit={TWEAK_LIMIT}
    />
    </div>
  );
}
