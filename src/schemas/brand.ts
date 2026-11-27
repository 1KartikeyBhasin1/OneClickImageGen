import { z } from "zod";

/**
 * BrandBrief — what S2 pulls out of the PDF, and the only brand context every
 * later stage is allowed to rely on.
 *
 * Why `.nullable()` and never `.optional()`: structured outputs run against a
 * strict JSON schema, where every property must appear in `required`. A field
 * the PDF didn't cover comes back as null, not missing.
 *
 * Why the brief is defined in halves: a structured-output schema is compiled
 * into a grammar, and the whole brief overruns the server's grammar size limit
 * — measured, not guessed, with `visual` the branch that tips it over. So S2
 * asks for it in two disjoint calls and merges the result. The halves are the
 * natural seam anyway: one reads what the brand *says*, the other reads what
 * the deck *looks like*. `confidence` sits in both, because either half can
 * infer, and the two arrays are concatenated on merge.
 */

export const PaletteEntry = z.object({
  hex: z.string().describe("Six-digit hex, with the leading #"),
  role: z.string().describe("e.g. primary, accent, background, text"),
  name: z.string().nullable(),
});

export const TypeEntry = z.object({
  family: z.string(),
  role: z.string().describe("e.g. display, headline, body, caption"),
});

export const Product = z.object({
  name: z.string(),
  sku: z.string().nullable(),
  description: z.string(),
  heroFeature: z.string().describe("The one thing this product is sold on"),
});

/** Dotted-path notes on anything inferred rather than read. */
export const Confidence = z
  .array(
    z.object({
      field: z.string().describe("Dotted path, e.g. 'visual.typography'"),
      note: z.string().describe("What the PDF did not say, and what was assumed instead"),
    }),
  )
  .describe("The honesty channel: anything inferred rather than read goes here.");

/** Half one — what the brand says about itself. */
export const BrandIdentity = z.object({
  brand: z.object({
    name: z.string(),
    category: z.string(),
    tagline: z.string().nullable(),
    mission: z.string(),
    whatTheyDo: z.string().describe("Plain-language description of the business"),
    whatTheyreBuildingOn: z
      .string()
      .describe("The equity, momentum or belief this campaign extends"),
  }),

  positioning: z.object({
    promise: z.string(),
    differentiators: z.array(z.string()),
    proofPoints: z.array(z.string()),
    competitors: z.array(z.string()),
  }),

  audience: z.object({
    primary: z.string(),
    secondary: z.string().nullable(),
    insights: z.array(z.string()).describe("Tensions or truths a campaign can press on"),
    objections: z.array(z.string()),
  }),

  voice: z.object({
    tone: z.array(z.string()),
    lexicon: z.object({
      use: z.array(z.string()),
      avoid: z.array(z.string()),
    }),
    sampleLines: z.array(z.string()).describe("Verbatim lines from the PDF that show the voice"),
  }),

  mandatories: z.array(z.string()).describe("Legal lines, required claims, disclaimers"),

  confidence: Confidence,
});

/** Half two — what the deck looks like, sells, and has already run. */
export const BrandCraft = z.object({
  visual: z.object({
    palette: z.array(PaletteEntry),
    typography: z.array(TypeEntry),
    imageryStyle: z
      .string()
      .describe(
        "Photographic/illustrative direction, e.g. 'sun-flared lifestyle, shallow DOF, warm grade'",
      ),
    logoRules: z.array(z.string()),
    motionStyle: z.string().nullable().describe("Feeds reel scripts if the PDF covers motion"),
    doNot: z.array(z.string()),
  }),

  products: z.array(Product),

  priorCampaign: z.object({
    idea: z.string(),
    executions: z.array(z.string()),
    whatWorked: z.string(),
    whatToAvoidRepeating: z
      .string()
      .describe("Used as the novelty constraint on the new campaign"),
  }),

  /** Where in the PDF the logo and product shots live, for the reference kit (S3). */
  assetHints: z.array(
    z.object({
      kind: z.enum(["logo", "product", "lifestyle", "texture", "other"]),
      page: z.number().int().describe("1-indexed PDF page"),
      describe: z.string().describe("What it is and where on the page it sits"),
    }),
  ),

  confidence: Confidence,
});

/**
 * The whole brief, as every stage after S2 sees it. Never requested from the
 * model directly — it is the merge of the two halves above.
 */
export const BrandBrief = z.object({
  ...BrandIdentity.shape,
  ...BrandCraft.shape,
});

export type BrandIdentity = z.infer<typeof BrandIdentity>;
export type BrandCraft = z.infer<typeof BrandCraft>;
export type BrandBrief = z.infer<typeof BrandBrief>;

/** Join the halves, concatenating the two honesty channels. */
export function mergeBrief(identity: BrandIdentity, craft: BrandCraft): BrandBrief {
  return {
    ...identity,
    ...craft,
    confidence: [...identity.confidence, ...craft.confidence],
  };
}
