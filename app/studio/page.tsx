import Link from "next/link";
import { loadRegisters } from "@/lite/house.ts";
import { listDocuments } from "@/lite/documents.ts";
import { listRuns } from "@/lite/run.ts";
import {
  LITE_BUDGET,
  QUALITY_COST,
  REFERENCE_COST,
  REFERENCE_THINKING_COST,
  THINKING_ESTIMATE,
} from "@/lite/cost.ts";
import { inr, USD_INR } from "@/lite/money.ts";
import { ART_LIMIT } from "@/lite/pipeline.ts";
import NewRun from "../NewRun.tsx";
import PlansTop from "../PlansTop.tsx";
import { when } from "../when.ts";
import AuthBoot from "../AuthBoot.tsx";
import { admitPage } from "@/auth/guard.ts";

/**
 * The front of the studio: start a set, or go back to one.
 *
 * Everything on the left spends money, so the money is on the left too — the
 * two ways a run can end are a choice between a price, not a checkbox buried in
 * options. Everything on the right is already paid for.
 *
 * Nothing is cached. The registers are files on disk, the documents are a
 * folder, and the runs change while you watch them.
 */
export const dynamic = "force-dynamic";

export default async function Home() {
  // Before any data is read: the run list is client material.
  if (!(await admitPage())) return <AuthBoot />;

  const [registers, documents, runs] = await Promise.all([
    loadRegisters(),
    listDocuments(),
    listRuns(12),
  ]);

  return (
    <div className="st">
    <PlansTop active="studio" />
    <main className="shell">
      <header className="masthead">
        <h1 className="wordmark">Image studio</h1>
        <p>
          A brand document in, a set of campaign frames out. The ideas and the
          prompts come first and cost cents; the pictures are a separate yes.
        </p>
      </header>

      <div className="layout">
        {/* Money, budget and quality are priced on the server: LITE_BUDGET_USD
            is not a public variable, so the browser cannot read it itself. */}
        <NewRun
          registers={registers}
          documents={documents}
          qualityCost={QUALITY_COST}
          thinking={THINKING_ESTIMATE}
          referenceCost={REFERENCE_COST}
          referenceThinking={REFERENCE_THINKING_COST}
          budget={LITE_BUDGET}
          rate={USD_INR}
          artLimit={ART_LIMIT}
        />

        <aside>
          <h2 className="aside-title">Made already</h2>
          {runs.length === 0 ? (
            <p className="empty">
              Nothing yet. The first set you make will sit here.
            </p>
          ) : (
            <div className="runs">
              {runs.map((r) => (
                <Link key={r.runId} href={`/runs/${r.runId}`} className="run-line">
                  <div className="run-brand">{r.brand ?? r.stem}</div>
                  <p className="run-idea">
                    {r.tagline ?? r.detail ?? "waiting to start"}
                  </p>
                  <div className="run-facts">
                    <span>{when(r.updatedAt)}</span>
                    <span>
                      {r.images > 0
                        ? `${r.images} drawn`
                        : r.creatives > 0
                          ? `${r.creatives} ideas`
                          : r.phase}
                    </span>
                    <span>{inr(r.costUsd)}</span>
                    {r.stale ? <span>stalled?</span> : null}
                  </div>
                </Link>
              ))}
            </div>
          )}
        </aside>
      </div>
    </main>
    </div>
  );
}
