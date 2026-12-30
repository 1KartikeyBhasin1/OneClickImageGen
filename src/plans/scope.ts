import { query } from "../db/client.ts";
import { isMonthKey, monthName } from "./dates.ts";
import type { Plan, PlanWeek } from "./schema.ts";

/**
 * What the account team has agreed for one client's month, beyond what the
 * earlier plans would carry forward, channel by channel:
 *
 *   Instagram & Facebook  image posts, reels, carousels a week
 *   LinkedIn              as usual / on / off, posts a week
 *   Google Business       as usual / on / off, posts a week
 *   Website (local SEO)   as usual / on / off; which local SEO work, the areas
 *                         and services to rank for, pages worked a week,
 *                         articles a week
 *   Podcast & YouTube     as usual / on / off, episodes in the month, Shorts
 *                         cut from them a week
 *   Special work          anything else, in the team's words
 *
 * Kept in the plan_scopes table, one row per client and month. A blank count or "as usual"
 * means the writer keeps what the earlier plans do. A scope is a requirement,
 * not a suggestion: the writer must meet it, and the counts are checked in
 * code after it answers (see scopeProblems), by asset code — M image posts,
 * R reels, C carousels, L LinkedIn, G Google Business, W website pages and
 * local SEO work, B articles, E podcast episodes, S YouTube Shorts.
 *
 * A month with no scope of its own is planned from the earlier plans alone,
 * which carry the last month's rhythm forward. The editor opens on the latest
 * earlier scope, so a change made once is easy to keep or to undo.
 */

export type Mode = "usual" | "on" | "off";

/**
 * The local SEO work a month can take on, as the team ticks it and as the
 * writer is told it. Website work here is local SEO first: blogs are one
 * part of it, counted apart.
 */
export const SEO_TASKS = {
  pages: {
    label: "Service and area pages",
    brief:
      "a page for each main service and each area the client serves — made where missing, rewritten where thin — each built around one local search phrase",
  },
  onpage: {
    label: "On-page SEO",
    brief:
      "the title, meta description, headings, body copy and image alt text of the key pages, worked around the local search phrases",
  },
  nap: {
    label: "Match the Google Business Profile",
    brief:
      "the same name, address and phone as the Google Business Profile on every page, the map and the reviews link on the site, and the profile linked to the right page",
  },
  schema: {
    label: "Schema markup",
    brief:
      "LocalBusiness (or the right specific type) and FAQ structured data on the key pages, passing Google's Rich Results Test",
  },
  speed: {
    label: "Speed and mobile",
    brief: "load speed and the mobile layout of the key pages, measured in PageSpeed Insights before and after",
  },
  citations: {
    label: "Local listings",
    brief:
      "the business listed with the same name, address and phone on the local directories that matter for it (Justdial, Practo, Sulekha and the like), old or wrong listings corrected",
  },
  tracking: {
    label: "Search Console and tracking",
    brief:
      "Google Search Console set up and the sitemap submitted, the key pages indexed, and calls, WhatsApp taps and form fills from the site tracked",
  },
} as const;

export type SeoTask = keyof typeof SEO_TASKS;

const isSeoTask = (t: unknown): t is SeoTask => typeof t === "string" && t in SEO_TASKS;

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
    /** The local SEO work this month, from SEO_TASKS. */
    tasks: SeoTask[];
    /** The areas and services the site should rank for: "Gurugram Sector 38, Dwarka; prostate, kidney stones". */
    targets: string;
    /** Pages built or optimised a week (W codes); null = the writer's choice. */
    pagesPerWeek: number | null;
    /** Articles a week (B codes); null = only where the work calls for one, 0 = none. */
    articlesPerWeek: number | null;
    /** Anything else about the website work, in the team's words. */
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
  website: { mode: "usual", tasks: [], targets: "", pagesPerWeek: null, articlesPerWeek: null, notes: "" },
  podcast: { mode: "usual", episodes: null, shortsPerWeek: null, notes: "" },
  extra: "",
  saved: "",
};

function checkMonth(month: string): string {
  if (!isMonthKey(month)) throw new Error(`"${month}" is not a month (YYYY-MM).`);
  return month;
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
    website?: {
      mode?: unknown;
      tasks?: unknown;
      targets?: unknown;
      pagesPerWeek?: unknown;
      articlesPerWeek?: unknown;
      forGbp?: unknown;
      notes?: unknown;
    };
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
    website: (() => {
      if (wm !== "on") return { ...EMPTY_SCOPE.website, mode: wm };
      // Earlier shapes: website work hung off GBP, then a "tie it to GBP" box.
      const tasks = Array.isArray(r.website?.tasks) ? r.website.tasks.filter(isSeoTask) : [];
      if ((legacyWebsite || r.website?.forGbp === true) && !tasks.includes("nap")) tasks.push("nap");
      return {
        mode: wm,
        tasks: [...new Set(tasks)],
        targets: String(r.website?.targets ?? "").trim(),
        pagesPerWeek: count(r.website?.pagesPerWeek),
        articlesPerWeek: legacyWebsite ? null : count(r.website?.articlesPerWeek),
        notes: String((legacyWebsite ? r.gbp?.websiteNotes : r.website?.notes) ?? "").trim(),
      };
    })(),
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
    const r = await query<{ doc: unknown }>(
      `SELECT doc FROM plan_scopes WHERE client = $1 AND month = $2`,
      [client, checkMonth(month)],
    );
    return r.rows[0] ? cleanScope(r.rows[0].doc) : undefined;
  } catch {
    return undefined;
  }
}

/** Save a month's scope; one that asks for nothing is removed, so "as usual" leaves no row behind. */
export async function saveScope(client: string, month: string, raw: unknown): Promise<Scope | undefined> {
  checkMonth(month);
  const scope = { ...cleanScope(raw), saved: new Date().toISOString() };
  if (!scopeIsSet(scope)) {
    await query(`DELETE FROM plan_scopes WHERE client = $1 AND month = $2`, [client, month]);
    return undefined;
  }
  await query(
    `INSERT INTO plan_scopes (client, month, doc) VALUES ($1, $2, $3)
     ON CONFLICT (client, month) DO UPDATE SET doc = EXCLUDED.doc`,
    [client, month, JSON.stringify(scope)],
  );
  return scope;
}

/** Every month this client has a scope for, oldest first. */
export async function scopeMonths(client: string): Promise<string[]> {
  const r = await query<{ month: string }>(
    `SELECT month FROM plan_scopes WHERE client = $1 ORDER BY month`,
    [client],
  );
  return r.rows.map((x) => x.month).filter(isMonthKey);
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

/** The short line the card shows: "5 posts/wk · LinkedIn 3/wk · GBP 2/wk · local SEO 2 pages/wk + 1 article/wk · special work". */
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
    const bits = [
      s.website.pagesPerWeek ? `${plural(s.website.pagesPerWeek, "page")}/wk` : "",
      s.website.articlesPerWeek ? `${plural(s.website.articlesPerWeek, "article")}/wk` : "",
    ].filter(Boolean);
    parts.push(`local SEO${bits.length ? ` ${bits.join(" + ")}` : ""}`);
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
    lines.push(`- Website: off. No website or local SEO work and no articles this month.`);
  } else if (w.mode === "usual") {
    lines.push(`- Website: as usual. Keep whatever the earlier plans do with it.`);
  } else {
    const tasks = w.tasks.length
      ? `The local SEO work agreed: ${w.tasks.map((t) => `${SEO_TASKS[t].label.toLowerCase()} — ${SEO_TASKS[t].brief}`).join("; ")}.`
      : `No list of tasks was ticked: plan the local SEO work the library shows the site most needs, and say why.`;
    lines.push(
      `- Website: on, and the work is local SEO — making the site rank in local search and agree with the ` +
        `Google Business Profile — not only publishing articles. Plan a "Website" channel with dated steps in ` +
        `its checklist. ${tasks}` +
        (w.targets ? ` The areas and services to rank for: ${w.targets}.` : ` Take the areas and services to rank for from the library; where it does not say, ask the client for them first.`) +
        ` Each page built or changed, and each piece of local SEO work, is a W… asset whose brief says what ` +
        `changes and where, with a LOCAL SEO field giving the search phrase, the area and the page, and DONE ` +
        `WHEN saying how it is checked live.` +
        (w.pagesPerWeek !== null && w.pagesPerWeek > 0
          ? ` Exactly ${w.pagesPerWeek} W… asset${w.pagesPerWeek === 1 ? "" : "s"} in every week.`
          : "") +
        (w.articlesPerWeek !== null && w.articlesPerWeek > 0
          ? ` And exactly ${w.articlesPerWeek} article${w.articlesPerWeek === 1 ? "" : "s"} published in every week (asset codes B…), each answering a question local buyers search for, with a SEO field and a link to the service page it supports.`
          : w.articlesPerWeek === 0
            ? ` No articles this month.`
            : ` Articles (B…) only where the local SEO work needs one.`) +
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
  if (s.website.mode === "on" && s.website.pagesPerWeek !== null) {
    checks.push({ kind: "website", n: s.website.pagesPerWeek, what: "website pages / local SEO items" });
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
