import type { BrandBrief } from "../schemas/brand.ts";
import type {
  CampaignConcept,
  DeliverablePlan,
  GuardianVerdict,
} from "../schemas/campaign.ts";
import { saveText } from "./store.ts";

/**
 * The gate document.
 *
 * Phase A's real output isn't the JSON — it's this. A human has to be able to
 * read the whole campaign in two minutes and decide whether to spend money on
 * pixels, and nobody does that by reading deliverables.json. The JSON stays
 * the machine contract; this is the thing you actually approve.
 */

function bullet(items: string[]): string {
  return items.length > 0 ? items.map((i) => `- ${i}`).join("\n") : "_none_";
}

export function campaignMarkdown(input: {
  brief: BrandBrief;
  concept: CampaignConcept;
  plan: DeliverablePlan;
  verdict: GuardianVerdict | null;
}): string {
  const { brief, concept, plan, verdict } = input;
  const out: string[] = [];

  out.push(`# ${concept.tagline}`);
  out.push(`**${brief.brand.name}** · ${brief.brand.category}\n`);
  out.push(`> ${concept.bigIdea}\n`);
  out.push(concept.manifesto);
  out.push(`\n**Why this works:** ${concept.rationale}`);
  out.push(`\n**Why it isn't the last campaign:** ${concept.noveltyVsPrior}`);

  const s = concept.selfScore;
  out.push(
    `\n**Self-assessed** — craft ${s.craft}/10 · on-brand ${s.onBrand}/10 · novelty ${s.novelty}/10 · feasibility ${s.feasibility}/10`,
  );
  out.push(`\n${s.reasoning}`);

  out.push(`\n## Pillars\n`);
  for (const p of concept.pillars) {
    out.push(`### ${p.name}`);
    out.push(`${p.angle}\n`);
    out.push(`_Emotion: ${p.emotion}_\n`);
  }

  out.push(`## Stills — ${plan.images.length}\n`);
  for (const img of plan.images) {
    out.push(`### ${img.id} · ${img.aspect} · ${img.pillar}`);
    out.push(`**“${img.copy.headline}”**${img.copy.subhead ? `  \n${img.copy.subhead}` : ""}`);
    out.push(`\nCTA: ${img.copy.cta} · ${img.placement}`);
    out.push(`\n_Objective:_ ${img.objective}`);
    out.push(`\n_Visual:_ ${img.visualDirection}\n`);
  }

  out.push(`## Carousels — ${plan.carousels.length}\n`);
  for (const car of plan.carousels) {
    out.push(`### ${car.id} · ${car.aspect} · ${car.pillar}`);
    out.push(`_Arc:_ ${car.narrativeArc}\n`);
    car.slides.forEach((slide, i) => {
      out.push(`**${i + 1}. ${slide.role} — “${slide.headline}”**`);
      if (slide.body) out.push(`${slide.body}`);
      out.push(`_Visual:_ ${slide.visualDirection}\n`);
    });
    out.push(`**Caption:** ${car.caption}\n`);
  }

  out.push(`## Reels — ${plan.reels.length}\n`);
  out.push(
    `_These are scripts and prompt packs. This system renders each shot's key-frame; the video itself is generated elsewhere._\n`,
  );
  for (const reel of plan.reels) {
    out.push(`### ${reel.id} · ${reel.totalDurationSec}s · ${reel.pillar}`);
    out.push(`**Hook:** ${reel.hook}\n`);
    for (const shot of reel.shots) {
      out.push(`**Shot ${shot.n} — ${shot.durationSec}s · ${shot.beat}**`);
      out.push(`- Camera: ${shot.cameraMove}`);
      out.push(`- Light: ${shot.lighting}`);
      out.push(`- Action: ${shot.subjectAction}`);
      if (shot.onScreenText) out.push(`- On screen: “${shot.onScreenText}”`);
      if (shot.voLine) out.push(`- VO: “${shot.voLine}”`);
      if (shot.sfx) out.push(`- SFX: ${shot.sfx}`);
      out.push(`\n\`\`\`\n${shot.videoPrompt}\n\`\`\`\n`);
    }
    out.push(`**Music:** ${reel.musicDirection}`);
    out.push(`\n**Editing:** ${reel.editingNotes}`);
    out.push(`\n**Caption:** ${reel.caption}\n`);
  }

  if (verdict) {
    out.push(`## Brand review — ${verdict.pass ? "PASS" : "FAIL"}\n`);
    out.push(verdict.summary);
    const v = verdict.scores;
    out.push(
      `\nVoice ${v.onBrandVoice}/10 · Visual ${v.onBrandVisual}/10 · Novelty ${v.noveltyVsPrior}/10 · Mandatories ${v.mandatoriesCovered}/10 · Format ${v.formatFitness}/10\n`,
    );
    if (verdict.violations.length > 0) {
      out.push(`### Outstanding\n`);
      for (const vi of verdict.violations) {
        out.push(`- **[${vi.severity}] ${vi.deliverableId}** — ${vi.rule}  \n  _Fix:_ ${vi.fix}`);
      }
      out.push("");
    }
  }

  out.push(`## Roads not taken\n`);
  for (const r of concept.rejected) {
    out.push(`- **${r.bigIdea}**  \n  _Dropped because:_ ${r.whyNot}`);
  }

  out.push(`\n## Assumptions this is built on\n`);
  out.push(
    `These were inferred from the deck, not stated in it. If any is wrong, fix \`brand-brief.json\` and re-run.\n`,
  );
  out.push(bullet(brief.confidence.map((c) => `**${c.field}** — ${c.note}`)));

  return `${out.join("\n")}\n`;
}

export async function writeCampaignMarkdown(
  runId: string,
  input: Parameters<typeof campaignMarkdown>[0],
): Promise<string> {
  return saveText(runId, "campaign.md", campaignMarkdown(input));
}
