# One-Click Campaign Generator — Build Plan

**Input:** a brand PDF (campaign idea + brand identity).
**Output, from one click:** a fresh campaign — image creatives, carousel creatives, and reel *scripts* built for AI video generation.

**Scope boundary:** this system does not generate video. It produces generation-ready reel packs — shot-by-shot prompts, VO script, on-screen text, music direction — plus the key-frame still for each shot. Video generation happens outside, in whatever tool you choose.

---

## 0. Decisions locked

| Decision | Choice |
|---|---|
| Run target | Local Next.js on Windows; runner adapter keeps a Vercel deploy open later |
| Approval gate | **Gate after the big idea.** Click 1 → concept + creative briefs (cheap). Click 2 → spend on pixels. |
| Video | Out of scope — scripts and key-frames only |
| Google key | Not needed any more (video leg removed) |

---

## 1. Verified model facts (checked 2026-11-25)

**Images — `gpt-image-1` is dead** (shut down 2026-10-23). Current:

| Model | Use here |
|---|---|
| `gpt-image-2.6-sunburst` | Hero stills, key-frames, anything needing edit-to-edit consistency; SVG export; markup-guided revision |
| `gpt-image-2.6-flare` | Carousel slides, variants, drafts (speed tier) |

- Endpoints: `POST /v1/images/generations`, `POST /v1/images/edits`
- **`/v1/images/edits` accepts a *list* of images** (`image[]`) — the brand-consistency mechanism. Logo + product + style anchor ride along on every render.
- `complexity`: `low|medium|high` (defaults `high`); `quality` is separate.
- **Markup-guided edits:** annotation PNG matching the first image's dimensions via `markup`. First image is the one edited, the rest are references. Never combine `markup` with `mask`. This is the surgical fix for QA failures.
- Pricing is token-based: image output $30/1M tokens, image input $8/1M, text input $5/1M.
- Confirmed sizes for the 2.6 pair aren't on the model page. Plan: generate at the nearest supported size, then crop to exact social dimensions in the compose layer — which we need anyway for 4:5.

**Claude** — default `claude-opus-5-5` ($4/$20 per MTok, 1M context, adaptive thinking, effort `low`→`max`). Native PDF input as a `document` content block (base64, ≤32MB / ≤600 pages): **no OCR or PDF-parsing library needed for the reasoning** — it sees palette swatches and logo lockups as images. Structured output via `output_config: {format: {...}}`. `claude-sonnet-5-5` for the cheap repetitive passes.

**Noted for your external video tool, not used here:** Veo 3.1's Gemini API preview IDs hit shutdown on 2026-10-22. The GA IDs (`veo-3.1-generate-001`) are Vertex-only, and need a GCP project. Google's Gemini-API successor is `gemini-omni-1.2-flash` (3–15s clips, native audio, ~$0.07/sec at 720p vs Veo 3.1's reported ~$0.40/sec at 720p — first-party docs on its capabilities are thin). Our reel packs stay model-neutral so they paste into any of them.

---

## 2. The pipeline

```
[ PDF dropped ]  ──▶  POST /api/campaigns  ──▶  runId

  ── PHASE A: thinking (cheap, ~2-4 min) ──────────────────────────────────┐
  │  S1  ingest        PDF → page images + embedded images extracted       │
  │  S2  brand-brief   Claude Opus 5.5 reads the PDF natively → BrandBrief │
  │  S4  ideate        3 competing big ideas → self-scored → 1 winner      │
  │  S5  creative-dir  winner → deliverables (image | carousel | reel)     │
  │  S6  copy          headlines, captions, hooks, CTAs, hashtags          │
  │  S7  guardian      brand-compliance + novelty-vs-prior gate (≤2 loops) │
  └────────────────────────────────────────────────────────────────────────┘
                            │
                     ◆ GATE: review the idea ◆
                            │
  ── PHASE B: pixels (~4-8 min) ───────────────────────────────────────────┐
  │  S3  reference-kit logo + product crops + 1 generated style anchor     │
  │  S8  compile       deliverables → AssetSpec[] (exact API payloads)     │
  │  ├─ S9a images     gpt-image-2.6 edits w/ reference kit     (parallel) │
  │  ├─ S9b carousels  art from model + copy composited in code (parallel) │
  │  └─ S9c reel packs shot prompts + VO + key-frame stills      (parallel) │
  │  S10 vision-QA     Claude Opus 5.5 inspects every asset → markup-fix   │
  │  S11 package       manifest.json + organised files + preview           │
  └────────────────────────────────────────────────────────────────────────┘
                            │
              [ gallery: regenerate any single asset · download .zip ]
```

Phase A is where quality is decided and costs a couple of dollars. Phase B is where money goes. The gate sits exactly on that seam.

---

## 3. Model assignment — why each one

| Stage | Model | Reason |
|---|---|---|
| S2 brand brief | `claude-opus-5-5`, effort `high`, structured output, **2 parallel calls** | Native PDF vision reads layout, palette, logo rules and tone pages in one pass. Split in halves — identity and craft — because the full brief's schema overruns the server's grammar size limit (measured; `visual` is the branch that tips it). The deck is sent twice; the halves merge, concatenating `confidence[]`. |
| S4 ideation | `claude-opus-5-5`, effort `xhigh`, adaptive thinking | The one stage where quality *is* the product; 3 ideas scored before committing |
| S5 creative direction | `claude-opus-5-5`, effort `high` | Holds brief + idea + format constraints at once |
| S6 copy | `claude-opus-5-5`, effort `medium` | Voice-matching against the brief's tone section |
| S7 brand guardian | `claude-sonnet-5-5`, structured output | Mechanical checklist scoring; runs on every revision loop |
| S8 prompt compilation | `claude-sonnet-5-5` | Deterministic transform, one call per asset |
| S9c reel scripts | `claude-opus-5-5`, effort `high` | Shot-level storytelling and promptcraft for video models |
| S9a/b art | `gpt-image-2.6-sunburst` (hero) / `-flare` (volume) | Best text-in-image, plus the multi-reference `edits` path |
| S10 vision QA | `claude-opus-5-5`, effort `medium` | Catches mangled logos, wrong palette, misspelled text |

Native SDKs (`@anthropic-ai/sdk`, `openai`), not a unified gateway — Claude's PDF document blocks need provider-native surface area. A gateway can layer on later for spend observability without touching stage code.

---

## 4. Data contracts

Every stage boundary is a zod-validated JSON artifact in the run directory. That is what makes the pipeline resumable, debuggable, and regenerable asset-by-asset.

```ts
// S2 — the brand's DNA, extracted once, then re-sent to every later call
type BrandBrief = {
  brand: { name; category; tagline?; mission; whatTheyDo; whatTheyreBuildingOn };
  positioning: { promise; differentiators[]; proofPoints[]; competitors[] };
  audience: { primary; secondary?; insights[]; objections[] };
  voice: { tone[]; lexicon: { use[]; avoid[] }; sampleLines[] };
  visual: {
    palette: { hex; role; name? }[];
    typography: { family; role }[];
    imageryStyle: string;        // "sun-flared lifestyle, shallow DOF, warm grade"
    logoRules: string[];
    motionStyle?: string;        // feeds reel scripts
    doNot: string[];
  };
  products: { name; sku?; description; heroFeature }[];
  priorCampaign: { idea; executions[]; whatWorked; whatToAvoidRepeating };
  mandatories: string[];         // legal lines, claims, disclaimers
  confidence: { field: string; note: string }[];   // what the PDF did NOT say
};

type CampaignConcept = {
  bigIdea; rationale; tagline; manifesto;
  pillars: { name; angle; emotion }[];
  noveltyVsPrior: string;
  selfScore: { craft; onBrand; novelty; feasibility };   // 1-10
  rejected: { bigIdea; whyNot }[];
};

type CreativeBrief =
  | { kind: "image";    id; pillar; objective; visualDirection;
      copy: { headline; subhead?; cta }; aspect: "1:1"|"4:5"|"9:16"|"16:9"; placement }
  | { kind: "carousel"; id; pillar; narrativeArc;
      slides: { role; visualDirection; headline; body? }[]; caption; aspect: "4:5"|"1:1" }
  | { kind: "reel";     id; pillar; hook; totalDurationSec; aspect: "9:16";
      shots: {
        n; beat; durationSec;
        videoPrompt;            // model-neutral, paste-ready
        cameraMove; lighting; subjectAction;
        keyFrameSpec;           // → generated as a still by S9c
        onScreenText?; voLine?; sfx?;
      }[];
      musicDirection; caption; editingNotes };

// S8 — the exact API payload; nothing left to interpret at call time
type AssetSpec = {
  id; deliverableId; type: "still"|"slide"|"keyframe";
  model; prompt; negatives?;
  referenceAssetIds: string[];     // from the reference kit
  size; complexity?; quality?;
  cropTo?: { w; h };               // exact social dimensions
  retryPolicy; costEstimateUsd;
};
```

**Why `AssetSpec` is its own stage:** regenerating one bad image must not re-run ideation. Edit the spec, re-run one job.

`confidence[]` is load-bearing. It records what the PDF genuinely did not say, so later stages invent openly instead of asserting invented facts — and you can see which parts of the campaign rest on guesses.

---

## 5. The reel pack (what replaces video generation)

Per reel, a folder you can hand to any video model:

```
reels/reel-01/
├─ script.md          # human-readable: hook, shot table, VO, music, editing notes
├─ shots.json         # machine-readable: one paste-ready prompt per shot
├─ keyframes/
│  ├─ shot-01.png     # generated still — the shot's first frame
│  ├─ shot-02.png
│  └─ shot-03.png
└─ caption.txt        # post copy + hashtags
```

Two properties make this worth more than a text script:

1. **The key-frames are real pixels, made from the brand reference kit.** Drop one into any image-to-video tool and the clip inherits the campaign's look. This is also why image-to-video beats text-to-video for brand work — and it's the part only this system can do.
2. **Prompts are model-neutral and duration-tagged.** Each shot carries its own `durationSec` and a self-contained prompt, so a 3×8s pack works on a tool with an 8s cap and a 15s tool alike.

Shot prompts are written to a fixed template — subject, action, camera move, lens/lighting, grade, audio cue — because video models reward that structure and it keeps shots mutually consistent.

---

## 6. The three techniques that make output look like one campaign

Most AI campaign output fails because 20 assets look like 20 unrelated images.

**a) The reference kit (S3).** Pull the logo and product shots out of the PDF's embedded images, crop them, then generate exactly **one** style anchor image from the brand's visual DNA. Every later image call goes to `/v1/images/edits` with `image[] = [canvas, logo, product, styleAnchor]`. Consistency comes from shared reference pixels, not from repeating adjectives.

**b) Copy composited in code.** The model renders art; a deterministic canvas layer typesets the text in brand fonts at exact palette hex, measuring each line with a real font engine so wrapping is correct for the actual typeface. gpt-image-2.6 renders text well, but "well" is not "the legally approved line, kerned correctly." Hybrid gets model-quality art plus pixel-exact copy. The un-composited frame is kept on disk, so a copy change re-draws instead of re-rendering — free, and it cannot alter the art.

**c) Still-first everything.** Key-frames, hero stills and carousel slides all come from the same reference kit and the same prompt compiler, so the reel's opening frame already matches the feed post beside it.

---

## 7. Project layout

```
one-click-generation/
├─ app/
│  ├─ page.tsx                  # the one click: dropzone + GENERATE + live progress
│  ├─ runs/[runId]/page.tsx     # concept gate, gallery, per-asset regenerate, zip
│  └─ api/
│     ├─ campaigns/route.ts     # POST → start Phase A
│     ├─ runs/[runId]/approve/  # the gate → start Phase B
│     ├─ runs/[runId]/stream/   # SSE stage progress
│     └─ assets/[id]/regenerate/
├─ src/
│  ├─ stages/                   # s1-ingest … s11-package — each: (input, ctx) => output
│  ├─ agents/                   # one file per agent: prompt + schema + call
│  ├─ providers/
│  │  ├─ anthropic.ts           # PDF blocks, structured outputs, prompt caching
│  │  └─ openai-image.ts        # generations + edits + markup
│  ├─ compose/                  # sharp/resvg text overlay, carousel templates, crops
│  ├─ runner/                   # durable run loop + checkpoints (adapter: local|workflow)
│  └─ schemas/                  # zod — single source of truth for every contract
├─ runs/<runId>/                # artifact tree: inputs, briefs, assets, manifest
└─ .env.local
```

The **runner adapter** is the one piece of deliberate indirection: a filesystem-checkpointed loop for local dev, swappable for Vercel Workflows on deploy. Stage code never knows which it runs under.

---

## 8. Cost per campaign

Assume 12 stills, 3 carousels × 5 slides, 3 reel packs × 3 key-frames = **36 renders**.

| Leg | Estimate |
|---|---|
| Phase A — Claude thinking | **$2 – 4** |
| Phase B — Claude (compile + reel scripts + vision QA) | **$1 – 2** |
| Phase B — images, 36 renders mixed sunburst/flare | **$5 – 9** |
| **Total** | **≈ $8 – 15** |

### The lite path — measured, 2026-11-26

The table above is the full eleven-stage pipeline. There is now a second, much
cheaper entry point for seeing whether an idea is worth paying to make properly:

```
npm run lite -- <file.pdf|.txt|.md> [--n 2] [--quality high] [--steer "..."] [--dry]
```

Measured on the Jaladhaara deck, 2 creatives rendered:

| Leg | Actual |
|---|---|
| Text extraction (`pdfjs`, no model) | **$0** |
| One Sonnet call — brief + idea + prompts | **$0.0248** |
| 2 renders, hero model at high quality, type in-frame | **$0.0968** |
| **Total** | **$0.1216** |

That is roughly 50x under the full pipeline, from three choices:

1. **Sonnet at effort `low`, not Opus at `xhigh`.** Thinking tokens are billed as
   output and dominate everything else: S4 alone spent 14,900 output tokens to
   write a ~2,500-token file. This call spent 1,466 in total.
2. **The PDF arrives as an extracted text layer, not a native document block** —
   1,279 tokens instead of ~39,000. The cost is real: colours that are only
   shown and never written down become invisible. On a deck that states its
   hexes, nothing is lost.
3. **One call does brief, idea and prompts together**, so the brand material is
   sent once instead of once per stage.

**The type is drawn by the image model, not composited.** The copy is specified
inside the image prompt — exact words in quotes, position, relative size, face,
colour — and comes back as part of the picture. `src/compose/typeset.ts` is no
longer in this path (the full pipeline still uses it). Type set this way sits in
the scene's own light and looks designed rather than stamped on; the cost is that
the words are pixels, so a misspelling means a re-render. Renders now use
`MODELS.imageHero` at `--quality high` (default): measured **$0.0429 a frame** at
4:5, which is only ~20% over the volume model at medium, and legible lettering is
the first thing the cheaper tiers give up.

Rendering the type instead of compositing it surfaced four defects. Each one was
visible only in the pixels, and each is a rule now:

- **The crop ate the headline.** `cropToAspect` takes 128px off the top *and*
  bottom of a 1024x1536 render to reach 4:5, and the model set the headline flush
  to the top edge of the canvas it was composing for, so the ascenders came back
  sliced. Telling the creative director to "keep type well inside the frame" did
  not fix it. `cropNote()` in `src/lite/pipeline.ts` now states the geometry in
  pixels — computed from `ASPECT_PLAN`, so it cannot drift — and is appended at
  render time by the same code that does the cutting. That fixed it outright.
- **Asking for room for the type empties the frame.** The first attempt returned
  a blank sky filling three quarters of the picture with a horizon jammed at the
  bottom. The fix is to name where the horizon sits and set the type over the
  quiet part of the real scene, rather than asking for calm space at all.
- **The model invents product UI unless forbidden in those words.** It wrote
  "Survey booked Thu 14 Dec, 9:00 AM" and "Profile listed" into the frames —
  fabricated app output, against a brand mandatory that every screen shown be
  real. Both the schema field and the system prompt now forbid any invented
  product surface by name: interface, status, confirmation, date, price, label,
  packaging copy, seal.
- **The smallest required element is the one that gets dropped.** The brand name
  and action went missing from both frames. It is now its own schema field
  (`closeLine`), the director must give it a stated position and size, and
  `promptGaps()` checks for free that every copy line actually reached the prompt
  — appending the close if it did not, since that one is a mandatory.

Nothing in the prompt is written for a particular client: the brand's name, its
palette, its typographic rule and its prohibitions all arrive from the document
at runtime. A worked example in the system prompt is given as `the words "…"`
with a placeholder hex, because a real brand's phrasing left in there steers the
next brand's campaign toward it.

A render that dies mid-flight (`terminated`, a dropped socket after a minute of
generation) is retried once, and only for transport errors — a prompt the model
refuses will refuse again, so retrying it just bills twice for the same answer.

What it still does not have: the guardian review loop and the vision QA pass.
Nothing checks the output against the brand's mandatories — read it before
publishing it. A `--dry` run writes the prompts and spends nothing on pixels.

Worth recording: on its first run the lite path independently reserved an empty
phone-shaped area for a real app screen, and listed "no real app screenshots
supplied" as its first gap — the exact structural finding that the full
pipeline's guardian took $4.68 and three passes to surface.

Dropping video generation takes an unbounded, unpriced line item off the bill — it was projected to dominate everything else combined. Guards still worth building: a per-run render budget, and QA-before-variants so a bad direction is caught on one image rather than twelve.

---

## 9. Build phases

| Phase | Deliverable | Proof it works | Status |
|---|---|---|---|
| P0 | Scaffold, env, provider adapters, zod schemas | 2 smoke tests: one Claude call, one image render | **done** — both passed, crop verified at 1024x1280 |
| P1 | S1–S2: PDF → `BrandBrief` | Drop a real brand PDF; check nothing invented outside `confidence[]` | **done** — run on the Jaladhaara deck, $0.50, 36 inferences all logged in `confidence[]`, nothing asserted that the deck did not say |
| P2 | S4–S7: ideation → deliverable briefs + guardian | **A full campaign on paper, near-zero spend** | **done** — full fixture run, $1.87, no pixels |
| P3 | S3 + S8 + S9: reference kit, compile, render | Assets that read as one brand | code complete; dry run compiles 30 specs; **no paid run yet** |
| P4 | Copy compositing | Exact copy, brand fonts, correct wrapping | **done** — verified on a real render |
| P5 | S11: reel packs + key-frames | One folder that drops straight into a video tool | written, runs as part of the render step |
| P6 | One-click UI, SSE progress, the gate, per-asset regenerate | Drop PDF → approve idea → walk away → package | not started (`renderAll` already emits progress) |
| P7 | S10 vision QA + cost guards + .zip export | QA catches a deliberately broken logo | cost guards done; QA and zip not started |

**P2 is the milestone that matters.** It proves the thinking is good before a cent goes to pixels, and it's cheap to iterate on. P3 onward costs real money per run.

---

## 10. Keys needed

```
ANTHROPIC_API_KEY=     # S2, S4-S8, S9c, S10
OPENAI_API_KEY=        # S9a, S9b, key-frames
```

That's the whole list now.
