import { readFile } from "node:fs/promises";
import path from "node:path";
import { addMonths, isMonthKey, monthName, monthOf, periodKey, toIso } from "../src/plans/dates.ts";
import { renderPlan } from "../src/plans/render.ts";
import {
  isPlanKey,
  listClients,
  listPlans,
  loadPlan,
  readHolds,
  savePdf,
  setHold,
  setSkipped,
  skippedFor,
} from "../src/plans/store.ts";

/**
 * Monthly plans, from the terminal.
 *
 *   npm run plan -- list
 *       every client and the plans on disk
 *
 *   npm run plan -- next all [--month 2027-01]
 *   npm run plan -- next konkan --note "figures arrived: ₹… a month"
 *       write next month's plan from the earlier ones, then render it.
 *       One Claude call per client. --month defaults to next month. A month
 *       that already has a plan needs --again.
 *
 *   npm run plan -- render [client|all] [--plan 2027-01]
 *       JSON to PDF again, after a hand edit. Free, no model call. Without
 *       --plan, each client's latest.
 *
 *   npm run plan -- approve konkan [--month 2027-01]
 *   npm run plan -- reject konkan --reason "week 3 repeats week 2" [--month 2027-01]
 *       the verdict on a month's plan. A rejection rewrites the plan from
 *       the reason (one Claude call). Every verdict is kept in
 *       in the database and read by every plan written after.
 *       --month defaults to next month.
 *
 *   npm run plan -- add "Jaladhaara" --about "Rainwater harvesting, Pune"
 *                      [--folder ../prometrix-reels/clients/Jaladhara] [--studio jaladhaara]
 *       a new client with no plans yet; their first month is written from the
 *       folders and studio documents linked here (repeat --folder or --studio
 *       for more than one). Free, no model call. Same as Add client on the page.
 *
 *   npm run plan -- scope konkan [--month 2027-02] [--posts 5] [--reels 1] [--carousels 0]
 *                     [--linkedin on|off|usual] [--linkedin-posts 3]
 *                     [--gbp on|off|usual] [--gbp-posts 2]
 *                     [--website on|off|usual] [--seo pages,onpage,nap,schema,speed,citations,tracking]
 *                     [--targets "Gurugram Sector 38, Dwarka; prostate, kidney stones"]
 *                     [--pages 2] [--articles 1] [--website-notes "fix the footer phone"]
 *                     [--podcast on|off|usual] [--episodes 2] [--shorts 3] [--podcast-notes "…"]
 *                     [--extra "landing page for the new clinic, live by 20 Feb"] [--clear]
 *       what has been agreed for the month, channel by channel, and special
 *       work. A count of "usual" clears it. The plan must meet it. Without
 *       flags, shows the month's scope. Free. Same as Scope on the page.
 *
 *   npm run plan -- skip kreo-health [--month 2027-01]
 *   npm run plan -- unskip kreo-health [--month 2027-01]
 *       leave a client out of that month's "next all" (and the page's top
 *       button) while they pause, or put them back. One month only; kept for
 *       the team in the database. Naming the client still writes it. Free.
 *
 *   npm run plan -- hold kreo-health [--reason "January unpaid"]
 *   npm run plan -- resume kreo-health
 *       a client who has not paid: nothing is written for them, and they are
 *       left out of "next all", until they are resumed. Same as On hold on the page.
 *
 *   npm run plan -- remove <client> --yes
 *       a client who has left: everything of theirs is deleted for good —
 *       plans, PDFs, verdicts, scopes, links, uploads. Without --yes it only
 *       says what would go. Same as Remove on the page.
 *
 *   npm run plan -- import <plan.pdf> --client <key>
 *       read a plan made by hand into the record, so the next month can
 *       continue from it. One Claude call.
 *
 * Plans live in Postgres (table plans, key 2027-01), each PDF in the blob
 * store at plans/<client>/<key>.pdf. The weekly plans from before (key
 * <monday>) stay as history.
 */

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

async function clientsFor(which: string | undefined): Promise<string[]> {
  const all = await listClients();
  if (!which || which === "all") return all;
  if (!all.includes(which)) {
    throw new Error(`No client "${which}". Known: ${all.join(", ") || "none yet"}.`);
  }
  return [which];
}

async function render(client: string, key: string): Promise<string> {
  const plan = await loadPlan(client, key);
  return savePdf(client, key, await renderPlan(plan));
}

/** A few at a time: nine clients one after another is a long wait, nine at once is a rate limit. */
async function eachLimited<T>(items: T[], limit: number, fn: (t: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: Math.min(limit, queue.length) }, async () => {
      for (let t = queue.shift(); t !== undefined; t = queue.shift()) await fn(t);
    }),
  );
}

async function main(): Promise<void> {
  const [command, target, ...rest] = process.argv.slice(2);
  const args = [target ?? "", ...rest];

  switch (command) {
    case "list": {
      for (const c of await listClients()) {
        const plans = await listPlans(c);
        console.log(`${c.padEnd(18)} ${plans.join("  ") || "(no plans)"}`);
      }
      return;
    }

    case "scope": {
      if (!target) throw new Error("Usage: plan scope <client> [--month 2027-02] [--posts 5] … (see the top of scripts/plan.ts)");
      const month = flag(args, "month") ?? addMonths(monthOf(toIso(new Date())), 1);
      const { readScope, saveScope, scopeSummary, EMPTY_SCOPE } = await import("../src/plans/scope.ts");
      const has = (n: string) => args.includes(`--${n}`);
      const asks = [
        "posts", "reels", "carousels", "linkedin", "linkedin-posts", "gbp", "gbp-posts",
        "website", "seo", "targets", "pages", "articles", "website-notes", "podcast", "episodes", "shorts", "podcast-notes", "extra", "clear",
      ].some(has);
      const current = (await readScope(target, month)) ?? EMPTY_SCOPE;
      if (!asks) {
        console.log(`  ${target} ${month}: ${scopeSummary(current) || "as usual (no scope)"}`);
        if (current.website.tasks.length) console.log(`    local SEO: ${current.website.tasks.join(", ")}`);
        if (current.website.targets) console.log(`    rank for: ${current.website.targets}`);
        if (current.website.notes) console.log(`    website: ${current.website.notes}`);
        if (current.podcast.notes) console.log(`    podcast: ${current.podcast.notes}`);
        if (current.extra) console.log(`    special work: ${current.extra}`);
        return;
      }
      const num = (n: string, v: number | null) => (has(n) ? (flag(args, n) === "usual" ? null : Number(flag(args, n))) : v);
      const mode = <T,>(n: string, v: T) => (has(n) ? (flag(args, n) as T) : v);
      const next = has("clear")
        ? EMPTY_SCOPE
        : {
            posts: num("posts", current.posts),
            reels: num("reels", current.reels),
            carousels: num("carousels", current.carousels),
            linkedin: {
              mode: mode("linkedin", current.linkedin.mode),
              postsPerWeek: num("linkedin-posts", current.linkedin.postsPerWeek),
            },
            gbp: { mode: mode("gbp", current.gbp.mode), postsPerWeek: num("gbp-posts", current.gbp.postsPerWeek) },
            website: {
              mode: mode("website", current.website.mode),
              tasks: has("seo") ? (flag(args, "seo") ?? "").split(",").map((t) => t.trim()) : current.website.tasks,
              targets: has("targets") ? (flag(args, "targets") ?? "") : current.website.targets,
              pagesPerWeek: num("pages", current.website.pagesPerWeek),
              articlesPerWeek: num("articles", current.website.articlesPerWeek),
              notes: has("website-notes") ? (flag(args, "website-notes") ?? "") : current.website.notes,
            },
            podcast: {
              mode: mode("podcast", current.podcast.mode),
              episodes: num("episodes", current.podcast.episodes),
              shortsPerWeek: num("shorts", current.podcast.shortsPerWeek),
              notes: has("podcast-notes") ? (flag(args, "podcast-notes") ?? "") : current.podcast.notes,
            },
            extra: has("extra") ? (flag(args, "extra") ?? "") : current.extra,
          };
      const saved = await saveScope(target, month, next);
      console.log(`  ${target} ${month}: ${saved ? scopeSummary(saved) : "as usual (scope cleared)"}`);
      console.log(`  Used the next time ${month} is written: npm run plan -- next ${target} --month ${month}${(await listPlans(target)).includes(month) ? " --again" : ""}`);
      return;
    }

    case "hold":
    case "resume": {
      // A client who has not paid: nothing is written for them until they are resumed.
      if (!target || target.startsWith("--")) throw new Error(`Usage: plan ${command} <client> [--reason "January unpaid"]`);
      const client = (await clientsFor(target))[0]!;
      const h = await setHold(client, command === "hold" ? { reason: flag(args, "reason") ?? "" } : null);
      console.log(h ? `${client}: on hold since ${h.since} (${h.reason}).` : `${client}: resumed.`);
      return;
    }

    case "skip":
    case "unskip": {
      // Leave a client out of one month's "next all" (and the page's top button), or put them back.
      if (!target || target.startsWith("--")) throw new Error(`Usage: plan ${command} <client> [--month 2027-01]`);
      const client = (await clientsFor(target))[0]!;
      const month = flag(args, "month") ?? addMonths(monthOf(toIso(new Date())), 1);
      if (!isMonthKey(month)) throw new Error(`--month is YYYY-MM, e.g. 2027-01.`);
      const now = await skippedFor(month);
      const list = await setSkipped(
        month,
        command === "skip" ? [...now, client] : now.filter((c) => c !== client),
      );
      console.log(
        `${monthName(month)}: ${list.length ? `skipping ${list.join(", ")}` : "no client skipped"}.`,
      );
      return;
    }

    case "remove": {
      if (!target) throw new Error("Usage: plan remove <client> --yes");
      const plans = await listPlans(target);
      if (!args.includes("--yes")) {
        console.log(
          `  This deletes ${target} for good: ${plans.length} plan(s) with their PDFs, verdicts, scopes, ` +
            `links and uploads. Run again with --yes to do it.`,
        );
        return;
      }
      const { deleteClient } = await import("../src/plans/store.ts");
      await deleteClient(target);
      console.log(`  ${target} removed.`);
      return;
    }

    case "render": {
      const asked = flag(args, "plan");
      if (asked && !isPlanKey(asked)) throw new Error(`--plan is a month (2027-01) or a week's Monday (2026-12-14).`);
      for (const c of await clientsFor(target?.startsWith("--") ? undefined : target)) {
        const plans = await listPlans(c);
        const key = asked ?? plans[plans.length - 1];
        if (!key || !plans.includes(key)) {
          console.warn(`  ${c}: no plan for ${asked ?? "any period"}`);
          continue;
        }
        console.log(`  ${c}: ${await render(c, key)}`);
      }
      return;
    }

    case "next": {
      if (!target) throw new Error("Say which client, or all.");
      const { generatePlan } = await import("../src/plans/generate.ts");
      const month = flag(args, "month") ?? addMonths(monthOf(toIso(new Date())), 1);
      if (!isMonthKey(month)) throw new Error(`--month is YYYY-MM, e.g. 2027-01.`);
      const note = flag(args, "note");
      const again = args.includes("--again");
      let clients = await clientsFor(target);
      if (target === "all") {
        // Clients paused for this month are left out of "all"; naming one still writes it.
        const skipped = await skippedFor(month);
        if (skipped.length) {
          console.log(`Skipping for ${monthName(month)}: ${skipped.join(", ")} (plan unskip <client> to include).`);
          clients = clients.filter((c) => !skipped.includes(c));
        }
        // Clients on hold are left out until they are resumed.
        const held = Object.keys(await readHolds()).filter((c) => clients.includes(c));
        if (held.length) {
          console.log(`On hold, not written: ${held.join(", ")} (plan resume <client> to include).`);
          clients = clients.filter((c) => !held.includes(c));
        }
      }
      if (note && clients.length > 1) {
        throw new Error("A --note is for one client. Put standing notes in a file in the client's library (Sources on the plans page).");
      }
      console.log(`Planning ${monthName(month)} for ${clients.length} client(s)…`);
      let spent = 0;
      const failed: string[] = [];
      await eachLimited(clients, 3, async (c) => {
        if ((await listPlans(c)).includes(month) && !again) {
          console.log(`  ${c}: already has a plan for ${month} — pass --again to replace it.`);
          return;
        }
        try {
          const g = await generatePlan({ client: c, month, note });
          spent += g.usage.costUsd;
          const pdf = await render(c, month);
          console.log(`  ${c}: "${g.plan.creative.headline}" · ${g.plan.assets.length} assets · $${g.usage.costUsd.toFixed(3)}\n    ${pdf}`);
          for (const p of g.problems) console.warn(`    ! ${p}`); for (const x of g.plan.gaps ?? []) console.warn(`    missing: ${x.item}${x.needs ? ` (for ${x.needs})` : ""}`);
        } catch (err) {
          failed.push(c);
          const lost = (err as { usage?: { costUsd: number } }).usage?.costUsd ?? 0;
          spent += lost;
          console.error(`  ${c}: failed — ${err instanceof Error ? err.message : String(err)}${lost ? ` ($${lost.toFixed(3)} spent)` : ""}`);
        }
      });
      console.log(`Done. $${spent.toFixed(3)} spent.${failed.length ? ` Failed: ${failed.join(", ")}.` : ""}`);
      if (failed.length) process.exitCode = 1;
      return;
    }

    case "approve":
    case "reject": {
      if (!target || target.startsWith("--")) throw new Error(`Usage: plan ${command} <client> [--month 2027-01]`);
      const client = (await clientsFor(target))[0]!;
      const month = flag(args, "month") ?? addMonths(monthOf(toIso(new Date())), 1);
      if (!isMonthKey(month) || !(await listPlans(client)).includes(month)) {
        throw new Error(`${client} has no plan for ${month}.`);
      }
      const reason = flag(args, "reason") ?? "";
      if (command === "reject" && !reason.trim()) {
        throw new Error(`Say why: plan reject ${client} --reason "..."  (the rewrite works from it)`);
      }
      const { recordVerdict } = await import("../src/plans/feedback.ts");
      const plan = await loadPlan(client, month);
      const verdict = command === "approve" ? "approved" : "rejected";
      await recordVerdict({ client, key: month, plan, verdict, reason });
      if (verdict === "approved") {
        console.log(`  ${client} ${month}: approved.`);
        return;
      }
      console.log(`  ${client} ${month}: rejected. Rewriting…`);
      const { generatePlan } = await import("../src/plans/generate.ts");
      const g = await generatePlan({ client, month, rejected: { plan, reason } });
      const pdf = await render(client, month);
      console.log(`  "${g.plan.creative.headline}" · ${g.plan.assets.length} assets · $${g.usage.costUsd.toFixed(3)}\n    ${pdf}`);
      for (const p of g.problems) console.warn(`    ! ${p}`); for (const x of g.plan.gaps ?? []) console.warn(`    missing: ${x.item}${x.needs ? ` (for ${x.needs})` : ""}`);
      return;
    }

    case "add": {
      if (!target) throw new Error('Usage: plan add "Client name" --about "what they do" [--folder <path>] [--studio <name>]');
      const all = (name: string) => args.flatMap((a, i) => (a === `--${name}` && args[i + 1] ? [args[i + 1]!] : []));
      const { createClient } = await import("../src/plans/store.ts");
      const { saveSources } = await import("../src/plans/sources.ts");
      const key = await createClient(target, flag(args, "about") ?? "");
      await saveSources(key, { folders: all("folder"), studio: all("studio") });
      console.log(`  Added ${target} as ${key}. Write their first month: npm run plan -- next ${key}`);
      return;
    }

    case "import": {
      const client = flag(args, "client");
      if (!target || !client) throw new Error("Usage: plan import <plan.pdf> --client <key>");
      const { importPlan } = await import("../src/plans/generate.ts");
      const { plan, file, usage } = await importPlan({ client, pdf: await readFile(target) });
      console.log(`  ${file} · ${plan.client.name} · ${plan.assets.length} assets · $${usage.costUsd.toFixed(3)}`);
      console.log(`  ${await render(client, periodKey(plan.period))}`);
      console.log(`  Compare it with ${path.basename(target)} before planning from it.`);
      return;
    }

    default:
      console.log(
        'Commands: list · add "Name" --about "..." · scope <client> · remove <client> --yes · next <client|all> · approve <client> · reject <client> --reason "..." · ' +
          "render [client|all] · import <pdf> --client <key>",
      );
      process.exitCode = command ? 1 : 0;
  }
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  // The plans are in Postgres now: an open pool would keep the process alive.
  .finally(async () => {
    const { pool } = await import("../src/db/client.ts");
    await pool().end().catch(() => undefined);
  });
