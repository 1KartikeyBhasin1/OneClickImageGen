import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Plan } from "./schema.ts";
import { clientDir } from "./store.ts";

/**
 * Who the client is, beyond what last month's plan happened to say.
 *
 * The plans carry the campaign, but not the business: what they sell, to
 * whom, where, for how much, and what they have confirmed may be said about
 * themselves. Without that the writer can only repeat the plans and leave
 * every figure to be "filled in from the client". So each client has a
 * profile, `plans/<client>/profile.md`, kept by the account team in plain
 * Markdown and read in full by every plan written for that client.
 *
 * Everything in it is treated as confirmed. Text inside <!-- --> is a hint
 * for whoever fills it in and is never sent, so an unfilled template costs
 * nothing and claims nothing.
 */

export function profilePath(client: string): string {
  return path.join(clientDir(client), "profile.md");
}

export async function readProfile(client: string): Promise<string | undefined> {
  try {
    const t = await readFile(profilePath(client), "utf8");
    return t.trim() ? t : undefined;
  } catch {
    return undefined;
  }
}

export async function saveProfile(client: string, text: string): Promise<void> {
  await writeFile(profilePath(client), text.replace(/\r\n/g, "\n").trimEnd() + "\n", "utf8");
}

/** What the writer reads: hints stripped, and nothing at all if only headings are left. */
export function profileForPrompt(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const stripped = text.replace(/<!--[\s\S]*?-->/g, "").replace(/\n{3,}/g, "\n\n").trim();
  const content = stripped
    .split("\n")
    .filter((l) => l.trim() && !l.trim().startsWith("#"))
    .join("\n")
    .trim();
  return content ? stripped : undefined;
}

/** Whether a profile says anything beyond its headings and hints. */
export function profileIsFilled(text: string | undefined): boolean {
  return profileForPrompt(text) !== undefined;
}

/**
 * A starting profile, filled with what the latest plan already states — the
 * one-line description, the language and the never-say rules, the objective —
 * and a hint under every heading the plans cannot answer.
 */
export function profileTemplate(plan: Plan | undefined, name: string): string {
  const rule = (label: string) =>
    plan?.creative.rules.find((r) => r.label.trim().toUpperCase() === label)?.text ?? "";
  const channels = plan?.channels.map((c) => `- ${c.name}: ${c.summary}`).join("\n") ?? "";
  return [
    `# ${plan?.client.name ?? name}`,
    "",
    "## What they do",
    plan?.client.descriptor ?? "",
    "<!-- The services or products, one a line, and the one they most want to sell. -->",
    "",
    "## Who they serve",
    "<!-- Who buys, where they live, what worries them, what makes them choose. -->",
    "",
    "## Where and how to reach them",
    "<!-- Area or address, phone or WhatsApp, booking link, hours. Only what is confirmed. -->",
    "",
    "## Facts we may use",
    "<!-- Prices, figures, credentials, years, results, reviews: only what the client has confirmed in writing. -->",
    "",
    "## What sets them apart",
    "<!-- Why them and not the next one: the two or three things that are true and checkable. -->",
    "",
    "## Channels",
    channels,
    "<!-- Which channels, how often, at what times. -->",
    "",
    "## Voice and language",
    rule("LANGUAGE"),
    "",
    "## Never",
    rule("NEVER"),
    "",
    "## What we are measured on",
    plan?.objective ?? "",
    "",
  ].join("\n");
}
