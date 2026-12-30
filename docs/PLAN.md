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

### A client on hold: not paid — 2026-12-29

A client who has not paid for the month (or the next) is put on hold from their card, with a reason. Unlike a skip, which is one month and only for the top button, a hold lasts until the client is resumed, and it stops the spending: `generatePlan` refuses a held client before any Claude call, so no plan, rewrite or rejection-rewrite goes through from the page, the API or the terminal. A held client is out of "Write N plans", the Write window and `next all`; out of the month's due count ("Written · 1 on hold"); and their tasks leave the to-do, which names who is held. Their plans and files stay as they are; Approve still works, since it costs nothing. Kept for the team in `plans/holds.json` ({ client: { since, reason } }); deleting a client clears their hold. Terminal: `plan hold <client> --reason "…"`, `plan resume <client>`.

### Inputs first, then the plan — 2026-12-29

The plans were written as if the client's inputs were still to come: every January plan asked for 4–12 things (logo files, page access, prices, FAQs, wording), many dated 28–31 December, and those became 104 tasks piled on 1 January in the to-do. That is not how the agency works. It collects everything from the client first, then plans.

So the writer is now told the library and the notes are what the team gathered, and the plan never asks the client for inputs. "From the client" (`neededFromClient`, kept by that name so older plans still load) lists only what the client does in the month: approving each week's batch in one sitting, being at a shoot or recording, signing off special work. Nothing is dated before the 1st — the check that allowed ten days early (sixteen with a podcast) now allows none — so the first pieces go out a few days in, once week 1's batch is approved. What the plan truly cannot do without and was not given goes in a new `gaps` list (item, and the pieces that need it), shown on the plans card for the team and printed in the terminal, never in the PDF. The model fills a `PlanDraft` where `gaps` is required, so it decides about them rather than leaving the field out; stored plans have it optional, since none before this had it. The PDF section reads "From the client this month" for monthly plans.

### The to-do list: the plans turned into tasks — 2026-12-29

A plan says what goes out and when, but not who does what by when. The plans' own checklists could not be the to-do list: Claude writes them, so the steps differ from client to client and month to month ("Image 1 designed and approved" is one step in one plan, two in another), and none of them has a "log the result" step though every piece's DONE WHEN asks for one.

So the tasks are worked out in code (`src/plans/tasks.ts`), never by Claude, from the plan's dates. Each kind of piece has a fixed chain: image post design → publish → log result; reel edit → publish → log; LinkedIn write → publish → log; Google post write → publish; article outline → draft → publish → check indexed; website page change → live and checked; Short cut → publish → log; podcast episode topic and guest → questions → recording → edit → client approval → upload → log. Articles the January plans filed under W are read by their label.

**The client approves a week at once**, as the team works: each week of the plan gets one batch, made three days before the week's first piece, sent two days before, approved the day before. A reel whose shoot falls after its batch cannot be in it; it is edited after the shoot and approved on its own the day before it goes out — which is what the plans themselves schedule (Dr Pradhan's Reel 1: shoot 4 Jan, approved 9 Jan). Episodes are always approved on their own.

The list also carries the plans' shoots and recording sessions, every step of special work (a channel that is not a regular one), and everything needed from the client. **One list for the whole team**, no per-person view — the team asked for every task in one place. Ticks and moves are saved beside the plan in `<month>.tasks.json`; a task's id hashes the piece's title, so a rewritten plan keeps the ticks on pieces it kept. The page is `/tasks`: Today, This week, Next week, the month and Overdue, with overdue carried at the top of Today and This week. January 2027's eleven plans come to 718 tasks.

### Adding a client who has never had a plan — 2026-12-15

Until now a client joined only by importing a plan made by hand, because the
writer continues from the plan before and refused a client without one. The
plans page now has **Add client**: a name, a line on what they do, and ticks
for the reels-repo folders and studio documents no client has linked yet
(ticked as the name is typed, when one looks like it). It makes
`plans/<key>/client.json` and `sources.json`, then opens their Sources for
uploads; `npm run plan -- add` does the same from the terminal. Free.

With no earlier plan, the writer is told it is the first plan and writes it
from the library and notes: "The first plan" in `house/planning.md` asks for a
system modest enough to run (2–3 posts and at most one reel a week unless the
notes say more), a rules table from the brand material, the setup inputs
(logo, colours, access, facts) asked for in the first days, and a first week
that needs none of them. A client with no files and no note is refused before
any spend. The plan takes the name the team gave; month 1.

Tested on a copy: Jaladhaara, added with the line "rainwater harvesting".
The writer read their deck, found a groundwater-survey booking app with an
Expert app, wrote January for surveyors ("Find Water. Get Found.", 8 images
and 4 reels, a week each for their readings, calendar, reach and first job),
and asked the client to confirm what they offer, since the line and the deck
disagreed. $0.54, 5½ minutes, no date problems.

### A month's scope: how much, Google Business, the website, special work — 2026-12-15

The writer kept each client's usual rhythm because the plans before were all
it had; a month agreed differently — five posts a week, the Google Business
Profile switched on, the site reworked for it, a landing page — had nowhere to
go but a free-text note. Each card now has **Scope** for the month on show:
image posts, reels and carousels a week (blank keeps the usual), Google
Business as usual / on / off with GBP posts a week, whether the website is
worked for it and what exactly, and special work in the team's words. It is
kept in `plans/<client>/<month>.scope.json`, opens on the latest earlier
scope, and is free; `npm run plan -- scope` does the same.

The writer gets it as `<this-month-scope>`, a requirement that outranks the
earlier plans' cadence, and "Meet the month's scope" in `house/planning.md`
says what a GBP post is, what website work for the profile covers, and that
special work is its own channel — steps, dated deliverables, what the client
must send — beside the regular content, so it reaches the PDF like any other
channel. After it answers, the counts are checked week by week by asset code
(M/L posts, R reels, C carousels, G GBP), and a GBP or website channel the
scope asks for and the plan lacks is reported. A card shows the scope under
the plan, and says when it was changed after the plan was written.

The cover tiles now wrap to a second row past six, and size to their text:
a month with GBP, a website and special work beside its content has seven.
If the week list still will not fit, its type steps down, so the cover stays
one page.

**Then channel by channel.** The first scope hung the website off GBP and
counted LinkedIn posts with Instagram's. It is now a section per channel:
Instagram & Facebook (image posts, reels, carousels a week), LinkedIn (as
usual / on / off, posts a week), Google Business (as usual / on / off, posts a
week), Website (as usual / on / off, articles a week, what the work is, and
whether it is tied to the Google profile), and special work. Articles get
their own code, B, so they can be counted apart from page work (W);
`house/planning.md` says what a LinkedIn post, a GBP post, an article and a
page change each are. Scopes saved in the first shape are read into the new
one.

**Website means local SEO.** The agency's website work is mostly making
the site rank locally, not publishing blogs, so the Website section became
"Website & local SEO": tick the work (service and area pages, on-page SEO,
matching the Google profile's name/address/phone/map/reviews, schema, speed
and mobile, local listings, Search Console and tracking — the list is
`SEO_TASKS` in `src/plans/scope.ts`), name the areas and services to rank
for, and set pages worked a week (W, counted) and articles a week (B,
counted). Each W brief carries a LOCAL SEO field — phrase, area, page — and a
DONE WHEN checked live; the doctrine orders the work foundations first
(tracking and name/address/phone, then pages, then the articles that link to
them). The old "tie it to GBP" box reads as the name/address/phone task.

**And the podcast.** Some clients have a podcast that goes up on YouTube
(Prometrix's "The Doctor Is In"). The scope has Podcast & YouTube: as usual /
on / off, episodes in the month — counted by the month, since a podcast is
not weekly — and YouTube Shorts cut from them a week, with notes for topics
and guests. Episodes are E, Shorts S. The doctrine plans each episode
backwards from its YouTube date (topic and guest, questions sent, one
recording sitting for both, edit, approval, upload), gives the brief TOPIC,
GUEST, OUTLINE, RECORDING and YOUTUBE (title, description with chapters,
thumbnail line, tags), and keeps every Short after its episode's recording.

### A client who leaves is removed for good — 2026-12-16

**Remove** on a card asks once, naming what goes — the client's plans and
PDFs, verdicts, scopes, links and uploads — then deletes `plans/<key>/`. The
client leaves the page, "Write missing plans" and the shared rejections. Their
folder in the reels repo and the studio's files are not touched. The first
version archived instead (moved the folder to `plans/_archived/` with a
Restore list); the account lead wanted a client who has left gone entirely,
so the archive, its list and `restore` went. If the plans folder was
committed, git still holds the old copy. `npm run plan -- remove <client>
--yes` does the same; without `--yes` it only says what would go.

### The writer reads the client's library, and does not repeat it — 2026-12-15

The image studio on this machine holds nothing about the clients: no decks,
no runs. What the agency knows lives in the team's reels repo,
`prometrix-reels/clients/<Client>/`: brand briefs, client notes, the notes on
every reel already made, old weekly plan PDFs, reports. So each client now
links its folders in `plans/<client>/sources.json` (the nine are linked), can
have old plans and documents uploaded into `plans/<client>/library/`, and
still reads the studio's material for its names when the studio has any.

`src/plans/sources.ts` reads all of it fresh for every plan, within 160k
characters (client notes first, then plans, then the newest past work, then
reports), and builds an **already-made** list — every reel and video folder,
every earlier plan's headline, week themes and asset titles, the studio's
ideas — that `house/planning.md` puts off limits: not the idea, not the hook,
not the headline reworded. Series and recurring formats continue.

Tested on a copy: February for Dr Pradhan left December's blood-in-urine story
and the reels already made for prostate, kidney and bladder, one a week, and
opened on his move to Shalby, Gurugram — a fact only the reels notes had; the
December plan still said Dwarka. About $0.01–0.08 more a plan.

`pdfjs-dist` joins `serverExternalPackages`: bundled, it could not read one
PDF inside Next, which the command line never showed.

**The studio's material arrived on main** ("build up", 2026-12-15): `decks/`
documents and standing briefs, `feedback/` verdicts and `runs/` for seven
clients, now tracked in the repo with the ignore rules for them removed, and
`plans/` committed beside them. `pdf-plans` takes both commits, and drops its
own `/plans/` ignore rule to match. Each client's `studio` names now point at
the studio's stems — axiona, caringtouch, konkan, kreo, pradhan, rightstep,
and Lex + vidya for Prometrix (December's plan owed a VIDYA brief). Edu
Consultancy and To Clean have none. That adds 3 files (5–40k characters) and
5–15 studio ideas to the already-made list per client; the largest library,
Dr Pradhan's, is 142k of the 160k budget.

### Each client gets a profile; the plans page gets its own face — 2026-12-15

Until now the writer knew a client only through their earlier plans: the one
line under the name, the campaign, the briefs. Nothing about what they sell,
to whom, for how much, or what they have confirmed — so every figure became
"filled in from the client". Each client now has `plans/<client>/profile.md`,
edited from the plans page, read in full by every plan written for them and
treated as confirmed. It opens as a draft filled from the latest plan (the
description, channels, language and never-say rules, objective) with a hint
under each heading the plans cannot answer; `<!-- hints -->` are stripped
before the writer sees it, so an unfilled template claims nothing. It replaces
the `notes.md` that was documented but never existed. A client with no profile
is said to have none, so the writer does not take silence for permission.

**Removed the same day.** The profile was a stand-in for knowledge the agency
already had and the writer could not reach. Once the library read the reels
repo and the studio's standing briefs (see above), it was a second place to
keep the same facts, one that would drift from the first. `profile.ts`, its
route and its editor are gone; none had been saved. Facts in a client's briefs
and notes are what the writer treats as confirmed, and a new one goes into the
client's folder, or an upload in Sources.

The page leaves the studio's grey lightbox — that grey is for judging
pictures — for paper white and the navy and teal of the PDFs, scoped under
`.pl`: the month with arrows, a strip of written / awaiting / approved /
spent, and a card per client with the month's line, its week themes and
counts, its channels, Open / Download, and Approve / Reject.

### Approve or reject, and the plans learn from it — 2026-12-15

Each month's plan is approved or rejected, on the page or with `plan approve`
/ `plan reject --reason`. A rejection must say why, and the plan is rewritten
at once from the reason with the rejected version beside it; the rejected
version is kept in `plans/<client>/rejected/`, and the rewrite comes back
unreviewed.

**The reasons are the point.** Every verdict goes into
`plans/<client>/feedback.jsonl`, and every plan written after carries the
record: this client's verdicts in full, and the last dozen rejections across
all clients, since "captions too long" is about the reviewer, not the client.
`house/planning.md` tells the writer a rejection reason is a standing
instruction and an approved plan is the standard. The file is plain JSON
lines: delete a line and the plans forget it.

Tested on a copy of `plans/`: told "at most 4 asks of the client, no caption
over two short sentences", the rewrite of Right Step went from 8 asks to 4 and
its longest caption from 179 characters to 110. A step on many scattered days
now prints as "14 dates · Thu 31 Dec – Sat 30" rather than wrapping down the
margin.

### The plans go monthly — 2026-12-15

The agency stops planning week by week: from January 2027 each client gets
one plan per calendar month. A month is the client's usual week four or five
times over, so the document stays the one they know and grows a layer: a theme
for each week inside the month, listed on the cover, and the briefs grouped
under the week they go out in. (A calendar page with every asset on its day
was tried and dropped: the cover and the week headings already say it.)

**The weeks are the calendar's, not the model's.** `weeksOfMonth` cuts the
month into Monday–Sunday weeks and folds a stub of three days or fewer into
its neighbour, so January 2027 opens with Fri 1 – Sun 10 rather than a weekend
on its own. The prompt lists those weeks with every date in them; the model
writes a theme for each, and the start and end it gives are overwritten.

**A plan's period is a month or a week.** The weekly plans of 14 Dec stay on
file as `plans/<client>/2026-12-14.json` and still render; months are kept as
`2027-01.json`. History is whatever came before, of either kind, which is how
January continues from the last week of December. Codes run on through the
month (M1–M8), a date from the month before reads "Wed 30 Dec", and the checks
now flag a post outside the month, prep more than ten days before it, a week
with nothing going out, and a theme count that does not match the calendar.
The answer is four times longer, so the call has 64k tokens.

### Images paused; the studio writes the Monday plans — 2026-12-15

On the `pdf-plans` branch the work is the weekly plan PDF each client gets on
Monday, not the frames. Image generation is paused inside the image adapter
(`IMAGES_PAUSED`, back on with `IMAGE_GENERATION=on`), the one place every
render, edit and revision passes through, and the studio's drawing routes
refuse up front so no run pays for ideas it cannot draw.

**A plan is JSON, the PDF is a rendering of it.** `src/plans/schema.ts` is the
shape read off the nine plans sent for 14–20 Dec; `src/plans/render.ts` sets
it in pdfkit to the same layout, for free, as often as anyone edits it. Every
date is stored ISO and the weekday is computed, because "Tue 16" for a
Wednesday is the error that looks completely correct.

**Next week is written from the weeks before it.** `generatePlan` sends the
client's last four plans, `plans/<client>/notes.md`, an optional note for the
week and any document in `decks/`, under the doctrine in `house/planning.md`:
continue the campaign rather than restart it, keep the client's channels and
slots and rules, never invent a figure, carry over what the client still owes.
One Sonnet call per client. Dates outside the week and a broken week count are
reported, not repaired.

A client joins with one earlier plan on disk: `npm run plan -- import` reads a
hand-made PDF into the record. The nine plans of 14 Dec were transcribed by
hand into `plans/` (gitignored, client material) as the first week of each
record.

### A brand whose characters are half the brand — 2026-12-01

The Caring Touch is a dental and eye practice whose communication is built on
two characters, Smiley and Blinky. The brief arrived with them drawn on a
sheet, and the obvious place to put that sheet was the reference library, where
somebody has to remember to tick it before every run. A mascot that is in the
work only when the operator remembers is not a mascot, and a frame that draws
one from memory gets the eyes wrong.

So a brand can now have a cast, `brand/<stem>/cast.png`, which loads like the
mark and attaches like a reference: shown to the director before the ideas are
written, attached to every render, and never falling back to the root folder,
because one brand's characters in another brand's work is worse than none.

**It is attached, and that is all it is.** Both the thinking block and the
render note say in as many words that this is not an instruction to put them in
the picture — which frames carry the cast, which character, doing what and at
what size, is the brief's business and the director's. The render note goes
further and says that if the scene does not mention them they are not in the
frame, because a reference image in the attachment list is a strong pull toward
drawing it.

**What it costs:** a reference billed on every frame of every set for that
client, the same way the standing look is. The new-run form counts it in the
price before anything is picked.

The alternative was a flag — "use the characters" — and that is the thing this
codebase keeps learning not to build. A flag would have made the decision once,
in the UI, for every frame of every set, which is how six identical insets in
six corners happen.

### Every frame was a big line with a small line under it — 2026-12-01

Two frames came back from the same run: a boy between two doors, a notebook
with both columns rubbed out. Different ideas, different constructions, and
the same creative — a headline, a support line beneath it, one word of the
headline tinted. The objection was that every set looks like this, and it was
right, because the schema could not express anything else. `headline` was a
required string under 40 characters. `supportLine` was described as "the line
under the headline". `accentWord` was "one word, copied verbatim from
headline, set in accentHex while the rest stays white" — which is why one word
in every frame of every set for every client has been a different colour. The
house direction said **Two lines, always**, and the word-count rule said "the
headline and the support line, and at most one more short element". A director
working inside that cannot invent a frame that is a paragraph, or a label on
an object, or one word, or silent. There was no decision to make.

**A schema is not a neutral container.** Every required field is an
instruction, and a field named after a layout slot is a layout instruction
given to every frame of every brand forever. Freeing the composition while the
fields still named the parts bought nothing: the model was placing a headline
and a support line wherever it liked.

So the slots are gone. A creative now carries `words`: a list, in reading
order, of every piece of type in the frame, each with the words themselves and
a note on what that piece is doing **in this frame, in the director's own
words** — not a slot name. One item or eight. A paragraph. An empty list, when
the picture is stronger silent. `accentWord` is deleted; `accentHex` survives
as the creative's colour, and where it goes is a composition decision stated
in the prompt.

The guard got better out of it rather than worse. `promptGaps` used to check a
headline and a support line, with a special case for the headline arriving
split around its tinted word. It now walks the list: whatever the director
recorded as being in the frame has to be quoted in the prompt the renderer is
sent. The check follows the frame instead of a shape.

**What it cost elsewhere:** `priorWork` remembered earlier runs by headline, so
it now remembers them by `dominantLine` — the longest thing a frame said,
which is a weaker signal when a frame is mostly type. Verdicts and the run
page needed the same. And runs made before today have no `words` at all, so
`loadCampaign` reads them through `withWords`, which translates the old
fields into a list on the way in. Nothing on disk is rewritten: a finished run
is the record of what was made and what it cost, and migrating it in place
would be editing history to match today's schema.

**What this re-opens:** the two-line rule existed because a reader scrolling
past should not have to decode a metaphor to find out what is being sold. That
requirement is still in the house direction, stated as the requirement rather
than as a layout — *if the picture is oblique, something in the frame is
plain*. Watch for the frame that is beautiful and says nothing.

### The composited close line came off — 2026-12-01

Every frame this flow had ever produced carried the same small line in a
corner — `<brand> · <action>` — drawn not by the image model but stamped on
afterwards by `applyLockup`, at a fixed size, in a corner the creative
nominated. A Right Step frame came back with it printed across the support
line the model had already composed, and the objection was not really about
that frame: **nothing in the UI could move it.** The one element guaranteed to
be in every frame was the one element nobody could art-direct.

The two entries below are the history of that line, and both were right about
the problem they were solving. The error was in the remedy. Pulling an element
out of the render buys reliability — it cannot be dropped, it cannot be
misspelled — and pays for it in composition: a line placed by code knows
nothing about the picture under it, so it can only be *fitted* (shrink it,
scrim it, move it to another corner) and never *composed with*. Type the model
draws is type the model built the frame around.

So the line is gone, and with it `closeLine`, `closeZone`, the nominated
corner, the per-pixel ink probe and the shrink-to-fit loop. What replaces it is
nothing: the brand's name and the call to action are now the director's
decision, frame by frame, quoted in `imagePrompt` like any other words and
placed wherever that particular picture has room — or left out of the frame.
`applyLockup` places one thing, the real brand mark, and only for a brand that
has supplied one; for a brand that has not, it returns the render untouched.

That last part fixed a second, quieter cost. The reserved top 15% was stated in
the house doctrine, so it was reserved for **every** brand — including the ones
with no `logo.png` anywhere on disk, which lost the top of every frame to
nothing at all. Whether anything is composited is a fact about a folder, so it
is now passed in at the call (`hasMark`): `markRule()` tells the director which
world it is composing for, and `markNote()` repeats it to the image model at
render time. No mark, no reserved anything.

**What this re-opens:** the drop rate that put the line in code to begin with.
The model dropped the brand sign-off in three of the first five frames when it
was merely asked for. It may drop it again — the difference is that it is no
longer mandatory, so a frame without it is a choice rather than a fault, and
`promptGaps()` still checks that the headline and the support line reached the
prompt. Watch the next sets for whether the brand ends up named at all.

### A reserved strip would have made every frame the same - 2026-11-27

A Konkan frame came back with the model's support line sitting on top of the
composited close line. The obvious fix was to state the bottom-eighth
reservation in pixels instead of prose, and it was the wrong fix: the client's
objection was that a rule applied to every frame of every brand is how a flow
starts producing one layout with the words swapped. They are right, and the
reservation was never really about taste - it existed only because
`applyLockup` always stamped the close line bottom-left.

So the close line stopped being a fixed position. The creative now returns
`closeZone` - `bottom-left`, `bottom-right` or `top-right` - naming the corner
it has left quiet for this particular picture, and the compositor places the
line there, flipping the text anchor and the legibility scrim to match.
Top-left is not offered because the brand mark goes there.

What this buys: one nominated corner is spoken for per frame instead of a
sixth of every frame, and the corner moves with the composition rather than the
composition bending around the corner. The first frame built this way put the
line bottom-right, under a spec panel, with the headline running full-width
along the bottom - a layout the old rule made impossible.

Also worth recording: the client supplied the real NDuro 3.0 figures and they
were the figures for a different model than the frame named. The brief now says
outright that the three spec rows are not interchangeable, because a panel
carrying one model's name and another's numbers is the one failure here that
looks completely correct.

### The creative director could not see the client's own work - 2026-11-27

Onboarding Konkan GreenCo came with a finished creative of theirs - the NDuro
3.0 product shot, olive ground, spec panel down the right. The look reference
had only ever gone to the image model, as a style reference on `images.edit`.
The creative director never saw it, which is backwards: the render leg copies
the surface while the leg that decides what to make is blind to it.

It now goes into the ideation call as an image block ahead of the document, with
a brief in both directions. Read off it: the register they are comfortable in,
how much type they carry, how they crop, which colours they actually use in
market. And do not re-make it - it is the thing that already exists, so the work
has to go somewhere else; if it is a product shot with a spec panel, that
territory is taken. Both frames the first run returned were situational with no
product in them at all, which is the evidence the second half landed.

Colour is the sharp edge here. The document says the palette is NOT DETERMINED
and warns off a green/clay/sand set the agency invented for an earlier plan. But
the reference plainly shows what they use. The resolution is to describe it as
observed in the client's own published material, never as the brand palette, and
to leave the gap standing in `gaps` until a brand sheet arrives - which is what
the run did, with ten gaps reported.

### `latest` meant two different things and cost $0.14 - 2026-11-27

`--render latest` re-rendered a finished Jaladhaara run instead of the Konkan
one. `resolveRunId("latest")` was written for `--recompose`, which needs a run
that HAS frames, so it walks past any run without them - exactly the runs
`--render` exists to serve. It skipped the dry run and found the newest
rendered one, billed for two frames that already existed, and looked like it
had worked.

The requirement is now stated by the caller: `resolveRunId(given, "campaign")`
for --render, `"frames"` for --recompose. And rendering a run that already has
frames needs `--again`, so the expensive case has to be asked for by name
rather than arrived at. A default that silently picks the wrong run and spends
money is worse than one that errors.

### The creative brief was living in a .ts file - 2026-11-27

Fair question from the user, and the answer was worse than the question: "why do
you change the code for everything? I will have multiple clients using the same
flow. You are making the code client-specific."

The code was not client-specific - there is no brand name and no branch on one
anywhere in `src/lite/`, and a new client was already just a document in
`decks/` plus an optional `brand/<stem>/` folder. But that was not the real
complaint. The real complaint was that every creative instruction - the
treatment menu, the two-lines rule, the cover-the-type gate, every "make it less
bland" - was a string literal inside `src/lite/pipeline.ts`. So each change of
taste arrived as a source patch from me. Taste is the thing that changes most
often and it was stored in the one place only a programmer can reach.

Three layers now, separated by who owns them:

| file | what it holds | changes when |
| --- | --- | --- |
| `house/art-direction.md` | how this shop makes anything, for any client | the craft improves |
| `house/modes/<name>.md` | the register a run is made in | a new register is wanted |
| `decks/<stem>.brief.md` | one client's standing direction | the client sends new direction |

`src/lite/house.ts` loads the first two at call time. A register is now a file,
not an enum member: drop `house/modes/urgent.md` in and it appears in the picker
on the next run, with its own first sentence as the blurb - there is no second
list of descriptions in the CLI to drift out of step. Nothing client-specific is
allowed in the first two layers: if it names a brand, it is in the wrong file.

The per-client brief is picked up automatically next to the document, so it is
standing direction rather than a `--steer` flag somebody has to remember. It
outranks the document on audience, angle and call to action, and does not
outrank it on facts - where the brief implies a claim the document cannot
support, that goes in `gaps`. `--steer` survives for one-off instructions.

A second thing fell out of this. `--dry` wrote prompts nobody could then
render: the text leg is the non-repeatable half, so asking for the same ideas
again returns different ones, and "render the two I just read" meant paying to
re-roll and hoping. `--render <run-id|latest>` reads `lite-campaign.json` back
and goes straight to pixels - no model call, no new run folder, no chance of
rendering something other than what was approved. Review costs $0.09 and the
pixels stay optional.

What onboarding a client costs now, end to end: `decks/<name>.pdf`, optionally
`decks/<name>.brief.md`, optionally `brand/<name>/logo.png`. No code. The first
Jaladhaara Expert run off the new brief came back on-audience on the first try -
"Years of readings. No shopfront." over an aerial of a lone resistivity line
across a ploughed field, and "Boots in ten districts. Name in one." over field
boots carrying four districts' soil - with "Register Today" replacing the
landowner CTA by itself.

### Freeing the layout emptied the picture - 2026-11-27

The first sets after the layout came unpinned were well made and about
nothing: a headline on a blank ruled page, a headline on a bare wooden wall.
The client's word was "bland", and the diagnosis was in the menu I had
written. "Flat colour ground", "page shot from above", "words painted in the
scene" are all descriptions of a *surface*, so the model picked a surface and
typeset on it. The old rigid brief had at least forced a photographed moment -
the layout was identical every time, but something was always happening in the
frame. Removing the template removed that too.

Conceptual mode already carried the right test - cover the type, is the idea
still there - and a blank ledger page fails it completely. The test was advice
and advice was not enough, so it became a required output: `withoutType`, in
which the model states what the frame communicates with every word deleted. An
answer like "a wall" or "an object on a background" is now visible in the run
log before a single image is paid for.

Alongside it, a gate in the brief: a treatment is a way of showing the idea and
never a surface to set words on, and something in the frame has to have
happened - a mark, a trace, a consequence, an absence, a thing caught
mid-action. The menu items that invited blankness were rewritten to say so: the
page has to carry evidence, the object on the flat ground has to be the thing
the idea is about in the state the idea puts it in.

Ideation effort went from medium to high at the same time, which took the text
leg from about $0.036 to about $0.125. Freeing the layout only pays off if the
idea underneath is strong enough to need one.

The next set returned a field gate standing open with its padlock hanging
unlocked and fresh tyre tracks running in to an empty plot, and a single course
of bricks on a footing with the trowel set solid in the mortar at blue hour.
Both read as a situation before any word is read.

### The layout was hardcoded, and it showed - 2026-11-27

Three brands in, every frame looked the same: a photograph, a dark gradient
across the top, a bold white headline flush left, one accent word, a support
line under it. The client asked whether the campaign was hardcoded somewhere.
It was. Not the campaign - the layout.

The system prompt carried a block called "The house art direction. Every frame
is built the same way", and it meant it literally: headline at a tenth of the
frame height, support line at six percent, white, flush left, gradient scrim
across the upper third to half. That is a template, and the model was
following it exactly. Every instruction about range - six territories, three
rejected openings, a different mechanic per frame, cross-run memory of
subjects and headlines - operated on *what was in the picture* while the
picture itself was pinned.

What replaced it: three fixed things, for reasons that are mechanical rather
than aesthetic - the top 15% is reserved because the mark is composited there,
the bottom eighth because the close line is, and the type has to be spellable
because the image model draws it. Everything else became a decision, named in
a new `treatment` field: nine example constructions (type as the subject, flat
colour ground, one word, small line and huge picture, lettering inside the
scene, a page shot from above, type at the foot, centred and symmetrical, two
scales in one line) and explicit permission to invent another. The scrim is
now conditional on there being a photograph to darken; the support line became
genuinely optional; face, size, case and alignment became the model's call.

`treatment` is also deduplicated the way `subject` already was - within a set,
and across runs through `priorWork`, so the next run is told which
constructions this brand has already had.

The first run after the change returned three frames at three different aspect
ratios, each built differently, and all three dropped the support line. One of
them put a closed laptop in the shot for a brand whose document says "do not
show people working at laptops - the premise is the laptop stays shut".

One defect came with it. The 9:16 frame set its line flush against the left
crop boundary. The margin warning was already stated in pixels and was
arithmetically correct - "at least 160px clear of all four edges" - and the
model still ignored it, because it cannot see the edge it is being asked to
measure from. It is now stated as a single named rectangle instead: a live
area of given pixel dimensions, centred on the canvas, that every letter sits
inside. Not yet verified against a render.

### Placing the real logo, and re-placing it for free — 2026-11-27

Two things were costing money they should not have.

**Re-rendering to check a compositing change.** Four runs that day cost $0.17
each to verify fixes that touched only the lockup — type contrast, the close
line, where the mark sits. Cross-run memory makes this worse than wasteful:
a re-run never reproduces the creative it is meant to be checking, so each one
answered a question nobody asked. Bare renders are now kept at `images/raw/`
and `--recompose <run-id|latest>` re-places the mark and the close line onto
them. No model call, no spend, same frame. This is the loop for anything to do
with type or the logo.

**Logos arrive on a card, not on transparency.** `src/lite/logo.ts` normalises
whatever the brand hands over, once, at load — the file on disk is untouched:

- Already has real transparency (>2% of pixels) → left alone.
- Otherwise the 1px border is sampled. Flat (channel spread < 14) → keyed out,
  whatever the colour; white, black and cream all work. Not flat → left alone
  with a note, because guessing at a photographic background makes a mess.
- Alpha is scaled by how far the mark's body sits from the ground, not by fixed
  distance thresholds. Thresholds fail badly: a dark mark sits ~327 units from a
  white card, so a pixel 29% covered already clears a cut-off of 95 and is
  written fully opaque while still mostly white. Scaling makes alpha mean
  coverage.
- Edge pixels are un-premultiplied against the removed ground, so a half-covered
  pixel carries the mark's true colour at half alpha. Skip this and every mark
  keyed off a white card wears a pale fringe on dark photographs.
- Trimmed to the mark's own bounding box, so `logoHeight` measures the mark and
  not its export padding.
- A mark whose pixels are all one colour (spread < 18) is safe to flip to white
  for dark backdrops, and that light variant is derived automatically rather
  than asked for. "One colour" is the right test, not "greyscale" — a flat teal
  wordmark recolours as cleanly as a black one. Multi-colour marks are left
  alone with a note.

**The real Jaladhaara mark proved the single-colour test insufficient.** It is a
coloured droplet beside a near-black wordmark — the usual shape of a logo — so
flipping the whole thing white bleached the globe inside the droplet. Measuring
its dark pixels separated them cleanly: the wordmark sits at chroma ~42, the
globe's blues at 80-141. `liftInkToWhite()` therefore lifts only dark, low-chroma
*ink* and leaves anything with real colour alone, which is what a brand does in
its own light-background lockup.

Any of png/jpg/jpeg/webp/svg is picked up from `brand/`, since nobody is ever
handed a file that happens to be called logo.png.

### Why it kept making the same creative — 2026-11-27

The client said the creative director was repeating itself. The record agreed:
across twelve runs off one deck, the headline "Is there water under this land?"
came back seven times, and the landowner frame was a wooden stake in a dry field
at low sun in four of five runs where the subject was recorded.

None of it was a model failure. Four causes, all in this repo:

1. **No memory between runs.** Same document, same prompt, no knowledge of ever
   having run — so each run re-derived the same obvious answer. `priorWork()`
   now reads every earlier run for that deck and passes the used headlines,
   subjects and ideas in as a do-not-repeat list. Costs nothing but the list.
2. **The style reference leaked its scene.** `brand/look.png` is a dry field at
   golden hour, and nothing told the render to take only the grade and the type
   from it. Every frame drifted back toward the reference's own location. One
   sentence appended at render time fixed it.
3. **The brief mandated golden hour.** "Strong directional natural light — low
   sun, early or late" was my wording, and it hard-coded the sameness. It now
   asks for varied light and names low sun as the default every competitor picks.
4. **The kill-test was invisible.** The prompt told the model to discard the
   obvious ideas but never asked to see them. `rejected` is now a required field
   of at least three. Its first use named "a farmer standing in a golden field at
   sunrise" — exactly the cliché it had been shipping.

Subjects before the fix: boundary stakes, survey marker stake, wooden boundary
stake. After: worn well lip, dry riverbed footprints, iron hand pump, rainy bus
window, lit roadside stall. Headline repetition stopped in the same run.

A deterministic `echoesPrior()` guard also warns when a new headline shares more
than half its content words with an earlier run's — it caught "Be the light they
find." against "Be the one they find.", which the prose rule had let through.

**One more defect, found by measuring rather than looking.** The composited
close line picked its colour from a brightness threshold, and a dried riverbed
in flat noon light measured 127.3 against a cut-off of 128 — so a coin flip put
white type on pale clay. At mid-tone neither ink reads, so no threshold can be
right. It now computes the real sRGB contrast ratio, takes the better ink, and
when even that falls below WCAG AA it lays a soft bottom gradient under the
line. Bare renders are also kept at `images/raw/`, so a logo supplied later can
be composited onto frames already paid for.

### The house art direction — 2026-11-27

The client supplied a finished creative they wanted matched. It superseded four
rules their own deck states, and they confirmed that: the deck's paper ground,
its serif-for-the-spoken-line rule, its split-frame layout and its ban on people
in shot are all dead. The deck still governs facts, claims, palette and product
rules; the house brief governs how the frame looks. That split is written into
the system prompt so it holds for any brand, not just this one.

The frame is now: one cinematic photograph full bleed, a gradient scrim
deepening the upper third, heavy bold sans flush left, and exactly one word of
the headline in the brand accent.

**The mark and the close line are composited, not drawn** (`src/lite/lockup.ts`).
The image model dropped the close line in three of the first five frames even
with the words, position and size all stated in the prompt, and it cannot draw a
real brand mark at all. Three rounds of sharper wording did not move it, so both
elements moved out of the render and into code: placed as fractions of the final
image, with the ink colour chosen by sampling the backdrop's Rec. 709 luma.
Across the four frames rendered since, the close line has not been missing once.
Assets come from `brand/` by convention — `logo.png`, `logo-light.png`,
`look.png` — and a missing file costs that element, not the run.

**A style reference beats prose.** Passing an approved frame as a reference
routes the render through `images.edit` and transfers grade, type weight and
layout without cloning the subject. It costs $0.067 a frame against $0.043, and
is worth it. Note that `input_fidelity: "high"` had to be removed: the hero model
400s on it, which means that reference path had never once run.

Three defects found and fixed by looking at the renders, not the logs: a dark
accent on a dark scrim is invisible (the prompt now asks for a legible tint of
the same hue), terminal punctuation is lost unless quoted onto the accent word,
and a 1-3 word CTA field degrades to a bare verb unless the schema demands a
verb and its object.

Measured: $0.1802 and $0.1716 for two 4:5 frames, against the $1 ceiling.

### The lite path — measured, 2026-11-26

The table above is the full eleven-stage pipeline. There is now a second, much
cheaper entry point for seeing whether an idea is worth paying to make properly:

```
npm run lite -- <file.pdf|.txt|.md> [--n 2] [--quality high] [--steer "..."]
                [--art "..."] [--dry]

  --steer reaches the writer and stops there. --art is appended to every
  frame’s image prompt as well, which is the only way a note about the
  picture itself reaches the model that draws it; it outranks the scene,
  and cannot touch the quoted copy, or the corner a supplied mark is
  placed into.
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

### The to-do opens on one box per client — 2026-12-29
The To-do now opens on a box per client, in the same card style as the monthly plans: overdue, due today, left this week and waiting on the client, the next task, and the month's progress. Clicking a box opens that client's tasks (the URL becomes `/tasks?client=<key>`, so a client's list can be linked), with "← All clients" to go back. "All tasks" keeps the combined list with its Client filter. A client on hold shows as a greyed box with the reason; their tasks stay hidden. Nothing here writes, so opening a box costs nothing.

### The image studio in the same look as the plans — 2026-12-29
All three pages now share one top bar: Monthly plans · To-do · Image studio (Plans · To-do · Studio on phones). The studio and its run pages take the plans' Prometrix palette (pale-blue ground, white panels, navy ink, teal accent) and the Onest face, replacing the grey lightbox chrome and ochre accent. The studio's own CSS variables keep their names and take the new values, so its layout rules are unchanged; the ochre still marks the same things (what spends money or records a verdict), now in teal. Runs saved before the writer kept a `rejected` list crashed on opening (12 of 53); they now read it as empty.
