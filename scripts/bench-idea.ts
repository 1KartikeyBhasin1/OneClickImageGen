import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { MODELS } from "../src/config.ts";
import { choose, type IdeaSketch } from "../src/plans/critic.ts";
import { feedbackContext, feedbackFor } from "../src/plans/feedback.ts";
import { Plan } from "../src/plans/schema.ts";
import { readScope } from "../src/plans/scope.ts";
import { pastPlanIdeas } from "../src/plans/sources.ts";
import { clientDir, listClients, loadPlan } from "../src/plans/store.ts";

/**
 * Does the reviewer put the idea the account lead kept above the one he sent back?
 *
 *   npm run bench-idea -- [--model claude-sonnet-5-5] [--client axiona-health]
 *
 * This replaced a benchmark that scored each plan on its own out of 25. That
 * one answered its question and the answer was no: across 24 plans the marks
 * put the three ideas the lead rejected at 14.67 on average and the 21 he never
 * complained about at 14.10, the top of the scale went unused in all 120
 * scores, and the bar as set failed 19 of 21 pieces of shipped work. Absolute
 * scoring does not work here, so the pipeline ranks instead, and the benchmark
 * has to ask the question the pipeline now asks.
 *
 * There is real labelled data for exactly that question, and only for that
 * question. A rejection rewrites the month in place and files the version that
 * was sent back under rejected/, so for two months both halves survive: what
 * the lead refused, and what he got instead and did not refuse. Put them in
 * front of the reviewer together, as candidates for the same month, and the
 * right answer is known in advance.
 *
 * Two contests is not a benchmark, and the output says so. It is a floor: a
 * reviewer that cannot win these cannot be trusted to pick between six ideas
 * nobody has judged.
 */

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf("--" + name);
  return i === -1 ? undefined : args[i + 1];
};
const model = flag("model") ?? MODELS.thinking;
const onlyClient = flag("client");

const LETTERS = "ABCDEFGH";

type Candidate = { sketch: IdeaSketch; label: "kept" | "sent back"; reason: string };
type Contest = { client: string; month: string; candidates: Candidate[] };

/**
 * A finished plan, cut back down to the sketch the reviewer sees.
 *
 * `risk` is not in a stored plan — nothing used to ask for it — so every
 * candidate says the same thing in that field. Equal blindness beats giving
 * one of them an invented strength.
 */
function asSketch(id: string, plan: Plan): IdeaSketch {
  return {
    id,
    line: plan.campaign.line,
    headline: plan.creative.headline,
    objective: plan.objective,
    mechanism: plan.campaign.focus,
    weeks: plan.weeks.map((w) => w.theme),
    risk: "not stated — this candidate was read back from a finished plan.",
  };
}

async function contests(): Promise<Contest[]> {
  const out: Contest[] = [];
  for (const client of (await listClients()).filter((c) => !onlyClient || c === onlyClient)) {
    const judged = await feedbackFor(client);
    const dir = path.join(clientDir(client), "rejected");
    const files = (await readdir(dir).catch(() => [] as string[])).filter((f) => f.endsWith(".json"));
    if (files.length === 0) continue;

    const byMonth = new Map<string, Candidate[]>();
    for (const name of files) {
      const plan = Plan.parse(JSON.parse(await readFile(path.join(dir, name), "utf8")));
      const month = plan.period.start.slice(0, 7);
      const entry = judged.find((f) => f.verdict === "rejected" && f.headline === plan.creative.headline);
      const list = byMonth.get(month) ?? [];
      list.push({
        sketch: asSketch("?", plan),
        label: "sent back",
        reason: entry?.reason ?? "rejected; no reason matched this version",
      });
      byMonth.set(month, list);
    }

    for (const [month, sent] of byMonth) {
      // The plan sitting at that month key now is the one that replaced them.
      const kept = await loadPlan(client, month).catch(() => undefined);
      if (!kept) continue;
      const candidates = [...sent, { sketch: asSketch("?", kept), label: "kept" as const, reason: "" }];
      // Lettered after assembly so the kept one is not always last.
      candidates.sort((a, b) => a.sketch.headline.localeCompare(b.sketch.headline));
      candidates.forEach((c, i) => (c.sketch = { ...c.sketch, id: LETTERS[i]! }));
      out.push({ client, month, candidates });
    }
  }
  return out;
}

async function main(): Promise<void> {
  const all = await contests();
  if (all.length === 0) {
    console.log("No month has both a rejected version and the one that replaced it. Nothing to measure.");
    return;
  }

  console.log(
    "Ranking " + all.length + " contest(s) on " + model + ". In each, one candidate is the idea the " +
      "account lead\nkept and the rest are what he sent back. First place should be the kept one.\n",
  );

  let spent = 0;
  let won = 0;
  const lines: string[] = [];

  for (const c of all) {
    const [alreadyMade, feedback, scope] = await Promise.all([
      pastPlanIdeas(c.client, c.month),
      feedbackContext(c.client, c.month),
      readScope(c.client, c.month),
    ]);

    const { chosen, usage } = await choose({
      ideas: c.candidates.map((x) => x.sketch),
      month: c.month,
      alreadyMade,
      scope,
      feedback,
      model,
    });
    spent += usage.costUsd;

    const labelOf = (id: string) => c.candidates.find((x) => x.sketch.id === id)?.label ?? "?";
    const right = labelOf(chosen.winner.id) === "kept";
    if (right) won += 1;

    console.log("=".repeat(96));
    console.log(c.client + "/" + c.month + " — " + c.candidates.length + " candidates — " +
      (right ? "CORRECT: kept idea placed first" : "WRONG: a rejected idea placed first"));
    console.log("=".repeat(96));

    for (const s of chosen.struck) {
      const label = labelOf(s.idea.id);
      console.log("  struck before ranking (" + label + "): \"" + s.idea.headline + "\"");
      for (const p of s.problems) console.log("      " + p.slice(0, 120));
      if (label === "sent back") console.log("      ^ caught in code, without the model's help.");
    }

    chosen.ranking.ranked.forEach((r, i) => {
      const cand = c.candidates.find((x) => x.sketch.id === r.id);
      console.log(
        "  " + (i + 1) + ". [" + (cand?.label ?? "?").toUpperCase().padEnd(9) + "] \"" +
          (cand?.sketch.headline ?? r.id) + "\"",
      );
      console.log("      because: " + r.because);
      if (cand?.reason) console.log("      the lead's reason: " + cand.reason);
    });

    console.log("  winner's verdict line: " + chosen.ranking.verdictLine);
    if (chosen.mustFix.length) {
      console.log("  and to fix on the way out:");
      for (const f of chosen.mustFix) console.log("      - " + f.problem.slice(0, 110));
    }
    console.log("");

    lines.push(
      c.client + "/" + c.month + ": " + (right ? "correct" : "WRONG") +
        " (kept idea placed " +
        (chosen.ranking.ranked.findIndex((r) => labelOf(r.id) === "kept") + 1 || "struck") + ")",
    );
  }

  console.log("=".repeat(96));
  console.log("RESULT: the kept idea placed first in " + won + " of " + all.length + " contest(s).");
  for (const l of lines) console.log("  " + l);
  console.log(
    "\nTwo contests cannot tell you the reviewer is good. They can tell you it is not broken,\n" +
      "and they are the only labelled comparisons that exist until the lead judges more months.",
  );
  console.log("\n$" + spent.toFixed(3) + " spent.");
}

await main();
