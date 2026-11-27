import type { DeliverablePlan } from "../schemas/campaign.ts";
import type { RenderedAsset } from "./s9-render.ts";
import { saveText } from "../run/store.ts";

/**
 * S11 — package the reels.
 *
 * This system does not generate video, so a reel's deliverable is a pack a
 * human takes into a video tool: one folder per reel holding the key frames
 * and a prompts file where each shot's `videoPrompt` sits alone in a fenced
 * block, ready to copy without picking it out of prose.
 *
 * Everything an editor needs is in that one file — durations, on-screen text,
 * voiceover, cut rhythm — so the folder travels on its own without the rest of
 * the run.
 */

export async function writeReelPacks(opts: {
  runId: string;
  plan: DeliverablePlan;
  assets: RenderedAsset[];
}): Promise<string[]> {
  const written: string[] = [];

  for (const reel of opts.plan.reels) {
    const frames = opts.assets.filter((a) => a.deliverableId === reel.id && a.error === null);
    const frameFor = (n: number) => frames.find((f) => f.specId.endsWith(`-k${String(n).padStart(2, "0")}`));

    const lines: string[] = [
      `# ${reel.id}`,
      "",
      `**Pillar:** ${reel.pillar}`,
      `**Hook (first 2s):** ${reel.hook}`,
      `**Total duration:** ${reel.totalDurationSec}s · ${reel.aspect}`,
      "",
      "> Each shot below is one generation. The prompt in the fenced block is",
      "> self-contained — paste it as-is, with no other context. Where a key",
      "> frame is listed, drive image-to-video from it instead for a frame that",
      "> already matches the brand.",
      "",
    ];

    for (const shot of reel.shots) {
      const frame = frameFor(shot.n);
      lines.push(
        `## Shot ${shot.n} — ${shot.durationSec}s`,
        "",
        `**Beat:** ${shot.beat}`,
        `**Camera:** ${shot.cameraMove}`,
        `**Light:** ${shot.lighting}`,
        `**Action:** ${shot.subjectAction}`,
        frame ? `**Key frame:** \`${frame.file.split("/").pop()}\`` : "**Key frame:** not rendered",
        "",
        "```text",
        shot.videoPrompt,
        "```",
        "",
      );
      if (shot.onScreenText) lines.push(`**On screen:** ${shot.onScreenText}`, "");
      if (shot.voLine) lines.push(`**VO:** ${shot.voLine}`, "");
      if (shot.sfx) lines.push(`**SFX:** ${shot.sfx}`, "");
    }

    lines.push(
      "## Editing notes",
      "",
      reel.editingNotes,
      "",
      "## Music",
      "",
      reel.musicDirection,
      "",
      "## Caption",
      "",
      reel.caption,
      "",
    );

    const sum = reel.shots.reduce((n, s) => n + s.durationSec, 0);
    if (sum !== reel.totalDurationSec) {
      // Surfaced rather than silently corrected: the guardian checks this, and
      // if one slipped through, the editor needs to know before cutting to it.
      lines.push(
        "---",
        "",
        `> ⚠ Shot durations sum to ${sum}s but the reel is specified as ${reel.totalDurationSec}s.`,
        "",
      );
    }

    written.push(await saveText(opts.runId, `reels/${reel.id}/prompts.md`, lines.join("\n")));
  }

  return written;
}

/** A flat index of everything the run produced, for the export zip and the UI. */
export async function writeManifest(opts: {
  runId: string;
  plan: DeliverablePlan;
  assets: RenderedAsset[];
}): Promise<string> {
  const ok = opts.assets.filter((a) => a.error === null);
  const lines: string[] = [
    "# Deliverables",
    "",
    `${ok.length} of ${opts.assets.length} assets rendered.`,
    "",
    "## Stills",
    "",
    ...opts.plan.images.map((img) => {
      const a = ok.find((x) => x.specId === img.id);
      return `- \`${a?.file ?? "— not rendered"}\` · ${img.aspect} · ${img.placement} · "${img.copy.headline}"`;
    }),
    "",
    "## Carousels",
    "",
    ...opts.plan.carousels.flatMap((car) => [
      `### ${car.id} (${car.slides.length} slides, ${car.aspect})`,
      "",
      ...car.slides.map((slide, i) => {
        const id = `${car.id}-s${String(i + 1).padStart(2, "0")}`;
        const a = ok.find((x) => x.specId === id);
        return `- ${slide.role}: \`${a?.file ?? "— not rendered"}\` · "${slide.headline}"`;
      }),
      "",
    ]),
    "## Reels",
    "",
    ...opts.plan.reels.map(
      (reel) =>
        `- \`reels/${reel.id}/prompts.md\` · ${reel.shots.length} shots · ${reel.totalDurationSec}s · ` +
        `${ok.filter((a) => a.deliverableId === reel.id).length} key frames`,
    ),
    "",
  ];

  const failed = opts.assets.filter((a) => a.error !== null);
  if (failed.length > 0) {
    lines.push(
      "## Failed",
      "",
      ...failed.map((f) => `- ${f.specId}: ${f.error}`),
      "",
      "Re-run the render step to retry these; assets already on disk are not re-rendered.",
      "",
    );
  }

  return saveText(opts.runId, "deliverables.md", lines.join("\n"));
}
