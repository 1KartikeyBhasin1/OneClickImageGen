import Link from "next/link";
import { notFound } from "next/navigation";
import { addMonths, monthOf, toIso } from "@/plans/dates.ts";
import { BRAND_SLOTS } from "@/plans/brand-slots.ts";
import { isClientKey, listPlans, loadPlan, readClientInfo } from "@/plans/store.ts";
import { admitPage } from "@/auth/guard.ts";
import AuthBoot from "../../../AuthBoot.tsx";
import BrandAssets from "../../../BrandAssets.tsx";
import BriefEditor from "../../../BriefEditor.tsx";
import StudioHeader from "../../../StudioHeader.tsx";

/**
 * One client's standing brief, with room to read it.
 *
 * Every plan and every image prompt on this branch is written from the brief,
 * and until now there was no way to see one: it sat in brands.brief_md behind
 * an API nothing linked to. Caring Touch's is eighteen thousand characters.
 * That is not a thing to edit in a panel.
 *
 * The brand's pictures are here too, under the text. A prompt is three lines
 * long because the logo, the cast and the house look ride along as pictures
 * rather than as sentences, which makes them half of the brief and not an
 * attachment to it — and until this page there was nowhere to put one, so the
 * clients whose folders were empty drew invented logos month after month.
 *
 * Nothing is cached: the point of the page is that somebody is changing it.
 */
export const dynamic = "force-dynamic";

export default async function BriefPage({
  params,
}: {
  params: Promise<{ client: string }>;
}) {
  const { client } = await params;
  if (!isClientKey(client)) notFound();

  // Before any data is read: the brief is client material.
  if (!(await admitPage())) return <AuthBoot />;

  const [info, keys] = await Promise.all([readClientInfo(client), listPlans(client)]);

  // Somewhere sensible to go next: the month this client actually has a plan
  // for, or next month if they have none yet.
  const last = keys[keys.length - 1];
  const month = last ?? addMonths(monthOf(toIso(new Date())), 1);

  // plan_clients.name is null for most clients: the name people actually use
  // is written into each plan, so the board reads it from the newest one.
  // This page does the same rather than putting a URL key where a name goes.
  const latest = last ? await loadPlan(client, last).catch(() => null) : null;
  const name = latest?.client.name ?? info?.name ?? client;
  const descriptor = latest?.client.descriptor ?? info?.descriptor ?? "";

  return (
    <div className="pl">
      <StudioHeader where="Brief" back={{ href: "/", label: "Monthly plans" }}>
        <Link href={`/plans/${client}/${month}/images`}>Pictures</Link>
      </StudioHeader>

      <main className="pl-main">
        <div className="pl-head">
          <div>
            <h1 className="pl-head-name">{name}</h1>
            <p className="pl-head-sub">{descriptor}</p>
          </div>
          <p className="pl-head-idea">
            The standing direction every plan and every picture is written from.
          </p>
        </div>

        <BriefEditor client={client} clientName={name} />

        <BrandAssets client={client} clientName={name} slots={BRAND_SLOTS} />
      </main>
    </div>
  );
}
