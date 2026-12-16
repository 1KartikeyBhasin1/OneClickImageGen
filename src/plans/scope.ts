import { readdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { isMonthKey, monthName } from "./dates.ts";
import type { Plan, PlanWeek } from "./schema.ts";
import { clientDir } from "./store.ts";

/**
 * What the account team has agreed for one client's month, beyond what the
 * earlier plans would carry forward, channel by channel:
 *
 *   Instagram & Facebook  image posts, reels, carousels a week
 *   LinkedIn              as usual / on / off, posts a week
 *   Google Business       as usual / on / off, posts a week
 *   Website               as usual / on / off, articles a week, what the work
 *                         is, and whether it is tied to the Google profile
 *   Podcast & YouTube     as usual / on / off, episodes in the month, Shorts
 *                         cut from them a week
 *   Special work          anything else, in the team's words
 *
 * Kept in `plans/<client>/<month>.scope.json`. A blank count or "as usual"
 * means the writer keeps what the earlier plans do. A scope is a requirement,
 * not a suggestion: the writer must meet it, and the counts are checked in
 * code after it answers (see scopeProblems), by asset code — M image posts,
 * R reels, C carousels, L LinkedIn, G Google Business, B articles, W other
 * website work, E podcast episodes, S YouTube Shorts.
 *
 * A month with no scope of its own is planned from the earlier plans alone,
 * which carry the last month's rhythm forward. The editor opens on the latest
 * earlier scope, so a change made once is easy to keep or to undo.
 */

export type Mode = "usual" | "on" | "off";

export type Scope = {
  /** Instagram & Facebook image posts a week (M codes); null = as usual. */
  posts: number | null;
  /** Reels a week (R codes); null = as usual. */
  reels: number | null;
  /** Carousels a week (C codes); null = as usual. */
  carousels: number | null;
  linkedin: {
    mode: Mode;
    /** LinkedIn posts a week (L codes) when on; null = the writer's choice. */
    postsPerWeek: number | null;
  };
  gbp: {
    mode: Mode;
    /** Google Business posts a week (G codes) when on; null = the writer's choice. */
    postsPerWeek: number | null;
  };
  website: {
    mode: Mode;
    /** Articles a week (B codes) when on; null = the writer's choice, 0 = none. */
    articlesPerWeek: number | null;
    /** Tie the site to the Google profile: local pages, name/address/phone, map, reviews. */
    forGbp: boolean;
    /** What the website work is, in the team's words. */
    notes: string;
  };
  podcast: {
    mode: Mode;
    /** Episodes recorded and published on YouTube this month (E codes); null = the writer's choice. Per month, not per week. */
    episodes: number | null;
    /** YouTube Shorts cut from the episodes, a week (S codes); null = the writer's choice, 0 = none. */
    shortsPerWeek: number | null;
    /** Topics, guests, format, in the team's words. */
    notes: string;
  };
  /** Any other work this month, in the team's words: planned as its own section. */
  extra: string;
  saved: string;
};

export const EMPTY_SCOPE: Scope = {
  posts: null,
  reels: null,
  carousels: null,
  linkedin: { mode: "usual", postsPerWeek: null },
  gbp: { mode: "usual", postsPerWeek: null },
  website: { mode: "usual", articlesPerWeek: null, forGbp: false, notes: "" },
  podcast: { mode: "usual", episodes: null, shortsPerWeek: null, notes: "" },
  extra: "",
  saved: "",
};

export function scopePath(client: string, month: string): string {
  if (!isMonthKey(month)) throw new Error(`"${month}" is not a month (YYYY-MM).`);
  return path.join(clientDir(client), `${month}.scope.json`);
}

/** A count from a form or a file: a whole number 0–21, or null for "as usual". */
function count(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(21, Math.round(n)));
}

function mode(v: unknown): Mode {
  return v === "on" || v === "off" ? v : "usual";
}

/** Anything that claims to be a scope, made into one. Reads the first shape too, where website work hung off GBP. */
export function cleanScope(raw: unknown): Scope {
  type Loose = {
    posts?: unknown;
    reels?: unknown;
    carousels?: unknown;
    linkedin?: { mode?: unknown; postsPerWeek?: unknown };
    gbp?: { mode?: unknown; postsPerWeek?: unknown; website?: unknown; websiteNotes?: unknown };
    website?: { mode?: unknown; articlesPerWeek?: unknown; forGbp?: unknown; notes?: unknown };
    podcast?: { mode?: unknown; episodes?: unknown; shortsPerWeek?: unknown; notes?: unknown };
    extra?: unknown;
    saved?: unknown;
  };
  const r = (raw ?? {}) as Loose;
  const li = mode(r.linkedin?.mode);
  const gb = mode(r.gbp?.mode);
  const legacyWebsite = !r.website && r.gbp?.website === true;
  const wm: Mode = legacyWebsite ? "on" : mode(r.website?.mode);
  const pm = mode(r.podcast?.mode);
  return {
    posts: count(r.posts),
    reels: count(r.reels),
    carousels: count(r.carousels),
    linkedin: { mode: li, postsPerWeek: li === "on" ? count(r.linkedin?.postsPerWeek) : null },
    gbp: { mode: gb, postsPerWeek: gb === "on" ? count(r.gbp?.postsPerWeek) : null },
    website: {
      mode: wm,
      articlesPerWeek: wm === "on" && !legacyWebsite ? count(r.website?.articlesPerWeek) : null,
      forGbp: wm === "on" && (legacyWebsite || r.website?.forGbp === true),
      notes:
        wm === "on" ? String((legacyWebsite ? r.gbp?.websiteNotes : r.website?.notes) ?? "").trim() : "",
    },
    podcast: {
      mode: pm,
      episodes: pm === "on" ? count(r.podcast?.episodes) : null,
      shortsPerWeek: pm === "on" ? count(r.podcast?.shortsPerWeek) : null,
      notes: pm === "on" ? String(r.podcast?.notes ?? "").trim() : "",
    },
    extra: String(r.extra ?? "").trim(),
    saved: typeof r.saved === "string" ? r.saved : "",
  };
}

/** Whether a scope asks for anything beyond the usual. */
export function scopeIsSet(s: Scope | undefined): boolean {
  if (!s) return false;
  return (
    s.posts !== null ||
    s.reels !== null ||
    s.carousels !== null ||
    s.linkedin.mode !== "usual" ||
    s.gbp.mode !== "usual" ||
    s.website.mode !== "usual" ||
    s.podcast.mode !== "usual" ||
    s.extra !== ""
  );
}

export async function readScope(client: string, month: string): Promise<Scope | undefined> {
  try {
    return cleanScope(JSON.parse(await readFile(scopePath(client, month), "utf8")));
  } catch {
    return undefined;
  }
}

/** Save a month's scope; one that asks for nothing is removed, so "as usual" leaves no file behind. */
export async function saveScope(client: string, month: string, raw: unknown): Promise<Scope | undefined> {
  const scope = { ...cleanScope(raw), saved: new Date().toISOString() };
  if (!scopeIsSet(scope)) {
    await unlink(scopePath(client, month)).catch(() => undefined);
    return undefined;
  }
  await writeFile(scopePath(client, month), JSON.stringify(scope, null, 2) + "\n", "utf8");
  return scope;
}

/** Every month this client has a scope for, oldest first. */
export async function scopeMonths(client: string): Promise<string[]> {
  const files = await readdir(clientDir(client)).catch(() => [] as string[]);
  return files
    .filter((f) => f.endsWith(".scope.json"))
    .map((f) => f.slice(0, -".scope.json".length))
    .filter(isMonthKey)
    .sort();
}

/** The latest scope before a month, for the editor to start from. */
export async function earlierScope(client: string, month: string): Promise<{ month: string; scope: Scope } | undefined> {
  const before = (await scopeMonths(client)).filter((m) => m < month);
  const m = before[before.length - 1];
  if (!m) return undefined;
  const scope = await readScope(client, m);
  return scope ? { month: m, scope } : undefined;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The short line the card shows: "5 posts/wk · LinkedIn 3/wk · GBP 2/wk · website, 1 article/wk + GBP · special work". */
export function scopeSummary(s: Scope): string {
  const parts: string[] = [];
  if (s.posts !== null) parts.push(`${plural(s.posts, "post")}/wk`);
  if (s.reels !== null) parts.push(`${plural(s.reels, "reel")}/wk`);
  if (s.carousels !== null) parts.push(`${plural(s.carousels, "carousel")}/wk`);
  const onOff = (name: string, m: Mode, n: number | null) =>
    m === "on" ? `${name}${n !== null ? ` ${n}/wk` : " on"}` : m === "off" ? `no ${name}` : null;
  const li = onOff("LinkedIn", s.linkedin.mode, s.linkedin.postsPerWeek);
  if (li) parts.push(li);
  const gbp = onOff("GBP", s.gbp.mode, s.gbp.postsPerWeek);
  if (gbp) parts.push(gbp);
  if (s.website.mode === "on") {
    const articles = s.website.articlesPerWeek ? `, ${plural(s.website.articlesPerWeek, "article")}/wk` : "";
    parts.push(`website${articles}${s.website.forGbp ? " + GBP pages" : ""}`);
  } else if (s.website.mode === "off") {
    parts.push("no website");
  }
  if (s.podcast.mode === "on") {
    const bits = [
      s.podcast.episodes !== null ? plural(s.podcast.episodes, "episode") : "",
      s.podcast.shortsPerWeek ? `${plural(s.podcast.shortsPerWeek, "Short")}/wk` : "",
    ].filter(Boolean);
    parts.push(`podcast${bits.length ? ` ${bits.join(" + ")}` : ""}`);
  } else if (s.podcast.mode === "off") {
    parts.push("no podcast");
  }
  if (s.extra) parts.push("special work");
  return parts.join(" · ");
}

/** The scope as the writer is given it: each line a requirement. */
export function scopeForPrompt(s: Scope, month: string): string {
  const per = (n: number | null, what: string, codes: string) =>
    n === null
      ? `- ${what}: as usual. Keep the cadence of the earlier plans.`
      : n === 0
        ? `- ${what}: none this month.`
        : `- ${what}: exactly ${n} in every week of the month (asset codes ${codes}), no more and no fewer.`;
  const lines = [
    per(s.posts, "Instagram & Facebook image posts", "M…"),
    per(s.reels, "Reels", "R…"),
    per(s.carousels, "Carousels", "C…"),
  ];

  const channel = (
    name: string,
    m: Mode,
    n: number | null,
    what: string,
    codes: string,
  ) => {
    if (m === "off") return `- ${name}: off. No ${name} channel, ${what} or tasks this month.`;
    if (m === "usual") return `- ${name}: as usual. Keep whatever the earlier plans do with it.`;
    return (
      `- ${name}: on. Plan a "${name}" channel with its own checklist` +
      (n !== null && n > 0
        ? ` and exactly ${n} ${what} in every week (asset codes ${codes}).`
        : n === 0
          ? `, but no ${what}: the work is on the profile itself.`
          : `, with ${what} (asset codes ${codes}) at a rhythm the client can keep.`)
    );
  };
  lines.push(channel("LinkedIn", s.linkedin.mode, s.linkedin.postsPerWeek, "LinkedIn posts", "L…"));
  lines.push(channel("Google Business Profile", s.gbp.mode, s.gbp.postsPerWeek, "GBP posts", "G…"));

  const w = s.website;
  if (w.mode === "off") {
    lines.push(`- Website: off. No website channel, articles or page work this month.`);
  } else if (w.mode === "usual") {
    lines.push(`- Website: as usual. Keep whatever the earlier plans do with it.`);
  } else {
    lines.push(
      `- Website: on. Plan a "Website" channel with dated steps in its checklist.` +
        (w.articlesPerWeek !== null && w.articlesPerWeek > 0
          ? ` Exactly ${w.articlesPerWeek} article${w.articlesPerWeek === 1 ? "" : "s"} published in every week (asset codes B…), each with a SEO field.`
          : w.articlesPerWeek === 0
            ? ` No articles this month.`
            : ` Articles (asset codes B…) only if the work below or the library calls for them.`) +
        ` Each page built or changed is a W… asset: what changes, where, and how it is checked live.` +
        (w.forGbp
          ? ` Tie the site to the Google Business Profile: the same name, address and phone on both, a page for each main service and area the profile names, the map and reviews link on the site, the profile linked to the right page; give those W… assets a LOCAL SEO field.`
          : "") +
        (w.notes ? ` What the team wants done: ${w.notes}` : ""),
    );
  }

  const pc = s.podcast;
  if (pc.mode === "off") {
    lines.push(`- Podcast & YouTube: off. No episodes, Shorts or podcast tasks this month.`);
  } else if (pc.mode === "usual") {
    lines.push(`- Podcast & YouTube: as usual. Keep whatever the earlier plans do with it.`);
  } else {
    lines.push(
      `- Podcast & YouTube: on. Plan a "Podcast" channel with dated steps in its checklist — topic and guest ` +
        `fixed, questions sent, recording, edit, approval, YouTube upload — and an E… asset brief for each episode.` +
        (pc.episodes !== null && pc.episodes > 0
          ? ` Exactly ${pc.episodes} episode${pc.episodes === 1 ? "" : "s"} published on YouTube in the month, no more and no fewer.`
          : pc.episodes === 0
            ? ` No new episodes this month: the work is on the channel and the clips.`
            : ` Episodes at a rhythm the client can record.`) +
        (pc.shortsPerWeek !== null && pc.shortsPerWeek > 0
          ? ` Exactly ${pc.shortsPerWeek} YouTube Short${pc.shortsPerWeek === 1 ? "" : "s"} in every week (asset codes S…): cut from this month's episodes once they are recorded, and before that from an episode already published.`
          : pc.shortsPerWeek === 0
            ? ` No Shorts this month.`
            : ` Shorts (asset codes S…) cut from the episodes where they carry a point on their own.`) +
        (pc.notes ? ` What the team wants: ${pc.notes}` : ""),
    );
  }

  if (s.extra) {
    lines.push(
      `- Special work this month, in the team's words: "${s.extra}". Plan it as its own channel, named for ` +
        `the work, with dated steps in its checklist, a brief for each deliverable, and what is needed from ` +
        `the client for it.`,
    );
  }
  return (
    `<this-month-scope>\nThe account team agreed this scope for ${monthName(month)}. It is a requirement and ` +
    `outranks the earlier plans' cadence wherever they differ; meet every line of it:\n${lines.join("\n")}\n` +
    `</this-month-scope>`
  );
}

type Kind = "posts" | "reels" | "carousels" | "linkedin" | "gbp" | "articles" | "website" | "episodes" | "shorts";

/** Which kind of piece an asset is, by its code. */
function kindOf(code: string): Kind | null {
  const c = code.trim().toUpperCase()[0];
  const map: Record<string, Kind> = {
    M: "posts",
    R: "reels",
    C: "carousels",
    L: "linkedin",
    G: "gbp",
    B: "articles",
    W: "website",
    E: "episodes",
    S: "shorts",
  };
  return (c && map[c]) || null;
}

/** Where the plan the writer gave misses the scope. Reported, like the date checks. */
export function scopeProblems(p: Plan, s: Scope, weeks: PlanWeek[]): string[] {
  const problems: string[] = [];
  const inWeek = (w: PlanWeek) =>
    p.assets.filter((a) => {
      const d = [...a.when.dates].sort()[0];
      return d !== undefined && d >= w.start && d <= w.end;
    });

  const checks: { kind: Kind; n: number; what: string }[] = [];
  if (s.posts !== null) checks.push({ kind: "posts", n: s.posts, what: "Instagram & Facebook image posts" });
  if (s.reels !== null) checks.push({ kind: "reels", n: s.reels, what: "reels" });
  if (s.carousels !== null) checks.push({ kind: "carousels", n: s.carousels, what: "carousels" });
  if (s.linkedin.mode === "on" && s.linkedin.postsPerWeek !== null) {
    checks.push({ kind: "linkedin", n: s.linkedin.postsPerWeek, what: "LinkedIn posts" });
  }
  if (s.gbp.mode === "on" && s.gbp.postsPerWeek !== null) {
    checks.push({ kind: "gbp", n: s.gbp.postsPerWeek, what: "GBP posts" });
  }
  if (s.website.mode === "on" && s.website.articlesPerWeek !== null) {
    checks.push({ kind: "articles", n: s.website.articlesPerWeek, what: "articles" });
  }
  if (s.podcast.mode === "on" && s.podcast.shortsPerWeek !== null) {
    checks.push({ kind: "shorts", n: s.podcast.shortsPerWeek, what: "YouTube Shorts" });
  }
  // Episodes are agreed by the month, not the week.
  if (s.podcast.mode === "on" && s.podcast.episodes !== null) {
    const got = p.assets.filter((a) => kindOf(a.code) === "episodes").length;
    if (got !== s.podcast.episodes) {
      problems.push(`the month has ${got} podcast episodes; the scope asks for ${s.podcast.episodes}.`);
    }
  }
  weeks.forEach((w, i) => {
    const assets = inWeek(w);
    for (const c of checks) {
      const got = assets.filter((a) => kindOf(a.code) === c.kind).length;
      if (got !== c.n) problems.push(`week ${i + 1} has ${got} ${c.what}; the scope asks for ${c.n}.`);
    }
  });

  const has = (re: RegExp, kinds: Kind[]) => ({
    channel: p.channels.some((c) => re.test(`${c.name} ${c.tileName}`)),
    assets: p.assets.some((a) => kinds.includes(kindOf(a.code) as Kind) || re.test(a.platform)),
  });
  const presence: [string, Mode, RegExp, Kind[]][] = [
    ["LinkedIn", s.linkedin.mode, /linkedin/i, ["linkedin"]],
    ["Google Business Profile", s.gbp.mode, /google|gbp/i, ["gbp"]],
    ["Website", s.website.mode, /web|site/i, ["articles", "website"]],
    ["Podcast", s.podcast.mode, /podcast|youtube/i, ["episodes", "shorts"]],
  ];
  for (const [name, m, re, kinds] of presence) {
    const found = has(re, kinds);
    if (m === "on" && !found.channel) problems.push(`the scope turns ${name} on, but the plan has no ${name} channel.`);
    if (m === "off" && (found.channel || found.assets)) problems.push(`the scope turns ${name} off, but the plan still has ${name} work.`);
  }
  return problems;
}
