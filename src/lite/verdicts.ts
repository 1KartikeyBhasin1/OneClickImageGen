import { mkdir, readFile, writeFile } from "node:fs/promises";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { RUNS_DIR } from "../config.ts";

/**
 * What the account team thought of the work, carried forward.
 *
 * The flow already knows what it has MADE for a brand — `priorWork` reads the
 * run manifests so a new run does not re-derive the same obvious answer. It
 * had no idea what anyone THOUGHT of any of it. So a frame that was called
 * bad could come back, in a slightly different hat, forever.
 *
 * This is the other half. One file per client, written by `--mark`, readable
 * and editable by hand, loaded into the brief on the next run.
 *
 * It is a data file on purpose. A verdict is the most client-specific thing
 * in the whole system — it is one person's taste about one brand's work — and
 * nothing that specific is allowed anywhere near the TypeScript.
 */

export const FEEDBACK_DIR = process.env.FEEDBACK_DIR ?? "feedback";

export type Verdict = "good" | "bad";

export type MarkInput = {
  stem: string;
  runId: string;
  slug: string;
  verdict: Verdict;
  note?: string;
  /**
   * Pulled off the run manifest so the entry can stand on its own later. The
   * longest line the frame said — frames have no headline field, so this is
   * whatever identifies it to a person reading the file back.
   */
  line?: string;
  treatment?: string;
  subject?: string;
  aspect?: string;
};

const HEADER = `# Verdicts

One line per frame, newest at the bottom. Written by \`--mark\`, and yours to
edit: a hand-written entry carries exactly as much weight as a generated one,
because the model is only ever reading this as prose.

What belongs in a note is the REASON, not the frame. "The paper half had a
dead band through the middle" teaches something. "Bad" teaches nothing, and a
verdict with no reason is close to worthless to the next run.
`;

export function feedbackPath(stem: string): string {
  return path.join(FEEDBACK_DIR, `${stem}.md`);
}

/** The whole file, verbatim, for the prompt. Missing is not an error. */
export async function loadVerdicts(stem: string): Promise<string | undefined> {
  try {
    const t = (await readFile(feedbackPath(stem), "utf8")).trim();
    return t.length > 0 ? t : undefined;
  } catch {
    return undefined;
  }
}

/** Find a frame by slug across every run, so `--mark` takes a bare slug. */
export async function findFrame(
  slug: string,
): Promise<{ runId: string; stem: string; creative: Record<string, unknown> } | undefined> {
  let dirs: string[] = [];
  try {
    dirs = (await readdir(RUNS_DIR, { withFileTypes: true }))
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort()
      .reverse(); // newest first — a re-run of the same slug marks the latest
  } catch {
    return undefined;
  }
  for (const runId of dirs) {
    try {
      const raw = await readFile(
        path.join(RUNS_DIR, runId, "lite-campaign.json"),
        "utf8",
      );
      const data = JSON.parse(raw) as { creatives?: Record<string, unknown>[] };
      const hit = data.creatives?.find((c) => c["id"] === slug);
      if (hit) {
        const stem = runId
          .split("-")
          .filter((p) => !/^\d+$/.test(p) && p !== "lite")
          .join("-");
        return { runId, stem, creative: hit };
      }
    } catch {
      // a run without a manifest is just a run we cannot mark
    }
  }
  return undefined;
}

export async function mark(input: MarkInput): Promise<string> {
  const file = feedbackPath(input.stem);
  await mkdir(path.dirname(file), { recursive: true });

  let body = "";
  try {
    body = await readFile(file, "utf8");
  } catch {
    body = HEADER;
  }
  if (!body.trimEnd().endsWith("---") && !body.includes("# Verdicts")) {
    body = HEADER + "\n" + body;
  }

  const when = new Date().toISOString().slice(0, 10);
  const facts = [input.aspect, input.treatment, input.subject]
    .filter(Boolean)
    .join(" · ");

  const entry = [
    ``,
    `## ${input.verdict === "good" ? "Liked" : "Rejected"} — ${input.line ?? input.slug}`,
    ``,
    `*${when} · \`${input.runId}/${input.slug}\`${facts ? ` · ${facts}` : ""}*`,
    ``,
    input.note
      ? `${input.note.trim().replace(/\s+$/, "")}${/[.!?]$/.test(input.note.trim()) ? "" : "."}`
      : `_No reason recorded. Add one — a verdict without a reason teaches the next run nothing._`,
    ``,
  ].join("\n");

  await writeFile(file, body.trimEnd() + "\n" + entry, "utf8");
  return file;
}

/**
 * How the verdicts are put to the creative director.
 *
 * The framing matters more than the content here. A list of liked frames is
 * one short step from a list of frames to copy, and that would quietly undo
 * the thing this flow is built to protect: every picture reaching its own
 * answer. So the instruction is explicit that a verdict is a judgement about
 * CRAFT — what read, what did not, what felt like the brand — and never a
 * layout to run again.
 */
export function verdictsBlock(verdicts: string): string {
  return (
    `\n\n<verdicts>\nWork for this brand has been reviewed before. What follows is what the ` +
    `account team said about it.\n\n${verdicts}\n\n` +
    `Read these as judgements about craft, not as templates. A liked frame tells ` +
    `you what register, what level of explanation and what kind of picture landed ` +
    `with this client — it does not tell you to build that frame again, and ` +
    `rebuilding it counts as repeating yourself exactly as much as any other ` +
    `reused construction does. A rejected ` +
    `frame names a specific fault: do not reproduce the fault, and do not avoid ` +
    `the whole territory it happened to sit in either.\n\n` +
    `Where a verdict and the brief disagree, the brief is the standing direction ` +
    `and a verdict is one reaction to one frame — follow the brief and note the ` +
    `tension in \`gaps\`.\n</verdicts>`
  );
}
