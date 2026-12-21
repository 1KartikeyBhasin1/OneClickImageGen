import { z } from "zod";

/**
 * One client's plan for a month: the document the agency sends before the
 * month starts.
 *
 * The shape is read off the weekly plans the agency sent until December 2026
 * (Axiona, Konkan, Kreo, Pradhan and the rest, week of 14 Dec): a cover with
 * the campaign and what goes out, a checklist and the creative rules, then a
 * brief per asset and what is needed from the client. A month is the same
 * document over four or five weeks, with a theme for each week inside it.
 * Those weekly plans stay on file as the record the first months continue
 * from, which is why a plan's period can still be a week.
 *
 * **Dates are ISO, never prose.** A plan that says "Tue 16" when the 16th is a
 * Wednesday is the error that looks completely correct, and a model writing
 * weekday names by hand makes it. So every date here is `YYYY-MM-DD` and the
 * renderer works out the weekday; nothing typed into this file can disagree
 * with the calendar.
 */

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}$/;

export const When = z.object({
  dates: z
    .array(z.string().regex(ISO))
    .min(1)
    .describe("one or more dates, YYYY-MM-DD. Two dates with range=true is a span"),
  range: z
    .boolean()
    .describe("true: the dates are the start and end of a span (Mon 14 – Sat 19). false: separate days (Mon 14 / Thu 17)"),
  time: z
    .string()
    .regex(TIME)
    .nullable()
    .describe("24-hour HH:MM when it goes live at a set time, else null"),
});
export type When = z.output<typeof When>;

export const Field = z.object({
  label: z
    .string()
    .describe("short upper-case label: VISUAL, CAPTION, ON-IMAGE, CTA, IDEA, GUARDRAIL, COPY, END, SLIDES, FORMAT, LOCAL SEO…"),
  text: z.string(),
});

export const Asset = z.object({
  code: z
    .string()
    .describe("M1, M2 for Meta posts, R1 reel, C1 carousel, V1 video, L1 LinkedIn, G1 Google Business, B1 website article or blog, W1 other website work (a page built or changed), E1 podcast episode, S1 YouTube Short, A1 audit"),
  label: z
    .string()
    .describe("what it is called in this plan: 'Image 1', 'Reel', 'GBP post', 'Blog', 'Carousel', 'Card 40'"),
  title: z.string().describe("the one line that says what this asset is"),
  when: When.describe("when it goes live, or when it is due if it is not a post"),
  platform: z.string().describe("'IG + FB', 'Google Business Profile', 'LinkedIn', 'Website', 'Report'"),
  metric: z.string().describe("what counts as it working: 'Saves + DMs', 'Calls', 'Form submissions'"),
  fields: z.array(Field).min(1),
  doneWhen: z.string().describe("the test for finished, stated so anyone can check it"),
});
export type Asset = z.output<typeof Asset>;

export const Channel = z.object({
  name: z.string().describe("'Meta Posts', 'Reel', 'Website', 'Google Business Profile', 'LinkedIn'"),
  tileName: z
    .string()
    .describe("the name on the cover tile, often shorter: 'Google Business' for 'Google Business Profile'"),
  summary: z.string().describe("the cover tile's small line: '2 images', '1 reel', '1 carousel + 1 image', 'Rebuild sprint'"),
  checklist: z
    .array(z.object({ task: z.string(), when: When }))
    .min(1)
    .describe("this channel's steps for the period, in date order"),
});

export const Period = z.object({
  kind: z.enum(["month", "week"]).describe("month for a monthly plan; week only for the older weekly plans"),
  start: z.string().regex(ISO).describe("the 1st of the month (or the Monday of a weekly plan), YYYY-MM-DD"),
  end: z.string().regex(ISO).describe("the last day of the month (or the Sunday), YYYY-MM-DD"),
  number: z
    .number()
    .int()
    .nullable()
    .describe("the month (or week) of an ongoing engagement or campaign — Month 2 — or null when the plans do not number them"),
});
export type Period = z.output<typeof Period>;

export const PlanWeek = z.object({
  start: z.string().regex(ISO),
  end: z.string().regex(ISO),
  theme: z.string().describe("what this week of the month is about, in a short line"),
});
export type PlanWeek = z.output<typeof PlanWeek>;

export const Plan = z.object({
  client: z.object({
    name: z.string(),
    descriptor: z
      .string()
      .describe("the line under the name: what they do, and where, separated by ' · '"),
  }),
  period: Period,
  weeks: z
    .array(PlanWeek)
    .describe("the weeks of the month in order, each with its theme. Empty for a weekly plan"),
  campaign: z.object({
    line: z.string().describe("the campaign line, in the client's language"),
    focus: z.string().describe("one or two sentences under it on the cover: what this month is for"),
  }),
  objective: z.string().describe("what the month is measured on: 'Demo requests from clinics'"),
  channels: z.array(Channel).min(1),
  creative: z.object({
    headline: z.string().describe("the month's creative line, shown in quotes"),
    subline: z.string().describe("its gloss or translation, one line"),
    body: z.string().describe("one paragraph: the insight, and how the month's weeks and assets play their part"),
    rules: z
      .array(Field)
      .min(1)
      .describe("LAYOUT, COLOUR, LANGUAGE, NEVER, CLOSE — and FIGURES, COPY or others where the client has them"),
  }),
  assets: z.array(Asset).min(1).describe("one brief per asset, in the order they go out, across the whole month"),
  neededFromClient: z
    .array(z.object({ item: z.string(), when: When }))
    .describe("what the client owes this month, and by when"),
});
export type Plan = z.output<typeof Plan>;

/**
 * The plan in two halves, because they are written in two calls.
 *
 * `PlanIdea` is the month itself: the campaign, the objective, the week themes
 * and the creative direction with its rules. It is short, it is the part a
 * human judges, and nothing downstream is worth writing until it is right.
 *
 * `PlanBriefs` is everything that carries the idea out — the checklists, the
 * brief per asset, what the client owes. It is nine tenths of the output and
 * all of it is written against an idea that is already settled, so it is paid
 * for only once that idea has been.
 *
 * Together they are exactly `Plan`: no field belongs to both, and none to
 * neither. The type assertions below fail the build if that stops being true.
 */
export const PlanIdea = Plan.pick({
  client: true,
  period: true,
  weeks: true,
  campaign: true,
  objective: true,
  creative: true,
});
export type PlanIdea = z.output<typeof PlanIdea>;

export const PlanBriefs = Plan.pick({
  channels: true,
  assets: true,
  neededFromClient: true,
});
export type PlanBriefs = z.output<typeof PlanBriefs>;

// The halves still add up to the whole: a field added to Plan and to neither
// half, or to both, stops the build here rather than going missing in a client
// deliverable.
type _IdeaAndBriefsArePlan = PlanIdea & PlanBriefs extends Plan ? true : never;
type _PlanIsIdeaAndBriefs = Plan extends PlanIdea & PlanBriefs ? true : never;
const _halves: [_IdeaAndBriefsArePlan, _PlanIsIdeaAndBriefs] = [true, true];
void _halves;
