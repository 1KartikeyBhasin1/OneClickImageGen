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
 * **The picture is asked for twice, on purpose.** VISUAL is the designer's
 * brief and the record of what was agreed. `imagePrompt` is for the image
 * model, and it commissions the finished post: the idea, the exact copy, and
 * an instruction to work out the layout. The image model sets type, and asking
 * it for a wordless photograph throws that away. The bench found that naming
 * every colour, position and weight makes the frame worse, not more
 * controlled, because it crowds out the model's own composing. House doctrine
 * is in house/planning.md.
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
  imagePrompt: z
    .string()
    .nullable()
    .default(null)
    .describe(
      "the prompt the image model is given for this asset's picture, when it has one of its own. " +
        "It commissions the finished post, not a backdrop: the image model sets type, so it is given " +
        "the copy and left to lay it out. Say what the post is and who it is for; say the one idea it " +
        "has to land, as an idea rather than as a picture; quote the exact words that go on the frame " +
        "— the ON-IMAGE line, its small line and the credential block, verbatim, in the plan's own " +
        "language; say that no words other than those appear; tell the model to work out the layout; " +
        "add a clause of mood and stop. Name the client and the real place where he is in frame. Say " +
        "nothing about colours, positions, crops, sizes, typefaces or composition, which the model " +
        "settles better itself. null when the asset has no picture of its own: a blog, a website " +
        "task, an audit, or a post that reuses another asset's image",
    ),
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
