import { z } from "zod";

/**
 * The reference kit: the brand's actual pixels, pulled out of its own deck.
 *
 * This is the mechanism that makes a campaign look like one campaign. Prompt
 * text can describe a logo; it cannot reproduce one. Every render that needs to
 * be on-brand rides on these files as references, so the colour, the knit, the
 * lockup and the house photographic style come from the brand rather than from
 * the image model's idea of the brand.
 */

export const RefKind = z.enum(["logo", "product", "lifestyle", "texture", "anchor"]);

export const ReferenceEntry = z.object({
  id: z.string(),
  kind: RefKind,
  /** Path relative to the run folder, e.g. "reference/logo-01.png". */
  file: z.string(),
  describe: z.string(),
  /** Source page, or null for the generated style anchor. */
  sourcePage: z.number().int().nullable(),
  /** Whether a human should sanity-check this crop before it drives 30 renders. */
  needsReview: z.boolean(),
  note: z.string().nullable(),
});

export const ReferenceKit = z.object({
  entries: z.array(ReferenceEntry),
});

export type RefKind = z.infer<typeof RefKind>;
export type ReferenceEntry = z.infer<typeof ReferenceEntry>;
export type ReferenceKit = z.infer<typeof ReferenceKit>;

/** What the vision pass returns for one page of the deck. */
export const BoxFindings = z.object({
  findings: z.array(
    z.object({
      index: z.number().int().describe("Index of the requested item, as given in the prompt"),
      found: z.boolean(),
      /** Normalised 0-1 against the page image, origin top-left. */
      box: z
        .object({
          x0: z.number(),
          y0: z.number(),
          x1: z.number(),
          y1: z.number(),
        })
        .nullable(),
      note: z.string(),
    }),
  ),
});
export type BoxFindings = z.infer<typeof BoxFindings>;
