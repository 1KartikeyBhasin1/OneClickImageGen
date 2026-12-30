import Link from "next/link";
import { notFound } from "next/navigation";
import { monthName, monthOf } from "@/plans/dates.ts";
import { isClientKey, isPlanKey, loadPlan } from "@/plans/store.ts";
import { admitPage } from "@/auth/guard.ts";
import AuthBoot from "../../../../AuthBoot.tsx";
import Creatives from "../../../../Creatives.tsx";
import StudioHeader from "../../../../StudioHeader.tsx";

/**
 * One client's pictures for one month, with the whole window to work in.
 *
 * This was a panel that unfolded inside the client's card on the board. The
 * card is about 700px wide and already holds the month's weeks, channels and
 * verdict, so a dozen prompts and their pictures had nowhere to go: every
 * frame landed wherever there was room, and reading a prompt meant scrolling
 * past the picture above it.
 *
 * A picture is also the thing most worth looking at properly, which a column
 * squeezed beside a card cannot do. So it is a page of its own, filtered to
 * one client and one month, reached from that client's card.
 *
 * Nothing is cached: prompts are rewritten and pictures kept while this page
 * is open, and the next visit must show what the last one saved.
 */
export const dynamic = "force-dynamic";

export default async function ImagesPage({
  params,
}: {
  params: Promise<{ client: string; key: string }>;
}) {
  const { client, key } = await params;
  if (!isClientKey(client) || !isPlanKey(key)) notFound();

  // Before any data is read: the plans are client material.
  if (!(await admitPage())) return <AuthBoot />;

  const plan = await loadPlan(client, key).catch(() => null);
  if (!plan) notFound();

  const label = monthName(monthOf(plan.period.start));

  return (
    <div className="pl">
      <StudioHeader where="Pictures" back={{ href: "/", label: "Monthly plans" }}>
        <Link href={`/plans/${client}/brief`}>Brief</Link>
      </StudioHeader>

      <main className="pl-main pl-wide">
        <div className="pl-head">
          <div>
            <h1 className="pl-head-name">{plan.client.name}</h1>
            <p className="pl-head-sub">
              {label} &middot; {plan.campaign.line}
            </p>
          </div>
          <p className="pl-head-idea">{plan.creative.headline}</p>
        </div>

        <Creatives client={client} clientName={plan.client.name} month={key} label={label} />
      </main>
    </div>
  );
}
