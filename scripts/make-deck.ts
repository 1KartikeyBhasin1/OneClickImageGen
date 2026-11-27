import PDFDocument from "pdfkit";
import { createWriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";

/**
 * Build the Jaladhaara brand deck.
 *
 * A one-off: it turns the brand material supplied in plain text into the kind
 * of PDF the pipeline is designed to read — a real deck with a colour system,
 * type specimens, layout rules and a current campaign, laid out rather than
 * listed, so S2 has something to read the way it would read a client's own
 * deck (including reading the art direction off the page, not just the words).
 *
 *   node --experimental-strip-types scripts/make-deck.ts
 */

const BLUE = "#11576B"; // landowner side
const OCHRE = "#A8572B"; // surveyor side
const PAPER = "#F4F1EA";
const INK = "#1A1A18";

const W = 960;
const H = 540;
const M = 64;

const doc = new PDFDocument({ size: [W, H], margin: 0, autoFirstPage: false });

await mkdir("decks", { recursive: true });
const out = createWriteStream("decks/jaladhaara.pdf");
doc.pipe(out);

type Align = "left" | "center";

function page(bg = PAPER): void {
  doc.addPage();
  doc.rect(0, 0, W, H).fill(bg);
}

function serif(size: number, color = INK): typeof doc {
  return doc.font("Times-Bold").fontSize(size).fillColor(color);
}

function sans(size: number, color = INK, bold = false): typeof doc {
  return doc
    .font(bold ? "Helvetica-Bold" : "Helvetica")
    .fontSize(size)
    .fillColor(color);
}

function label(text: string, x: number, y: number, color = INK): void {
  sans(8, color, true).text(text.toUpperCase(), x, y, { characterSpacing: 2 });
}

function body(text: string, x: number, y: number, width: number, color = INK, size = 11): void {
  sans(size, color).text(text, x, y, { width, lineGap: 4 });
}

function rule(x: number, y: number, width: number, color = INK): void {
  doc.rect(x, y, width, 1.5).fill(color);
}

function pageNo(n: string): void {
  sans(8, INK).fillOpacity(0.45).text(n, W - M - 40, H - 36, { width: 40, align: "right" });
  doc.fillOpacity(1);
}

// ── 1. Cover ──────────────────────────────────────────────────────────────────
page(PAPER);
doc.rect(0, 0, W / 2, H).fill(BLUE);
doc.rect(W / 2, 0, W / 2, H).fill(OCHRE);
doc.rect(M, M, W - M * 2, H - M * 2).fill(PAPER);

serif(72, INK).text("Jaladhaara", M + 44, M + 72);
rule(M + 48, M + 168, 120, BLUE);
rule(M + 168, M + 168, 120, OCHRE);
serif(30, INK).fillOpacity(0.8).text("Find Water. Get Found.", M + 44, M + 196);
doc.fillOpacity(1);
body(
  "Brand and campaign deck · Groundwater survey booking, both sides of the market.",
  M + 48,
  M + 258,
  420,
  INK,
  12,
);
label("Prometrix · Eyas Ventures", M + 48, H - M - 56);

// ── 2. What it is ─────────────────────────────────────────────────────────────
page(PAPER);
label("What the company is", M, M, INK);
serif(40, INK).text("One app, two sides of\na market that never met.", M, M + 26, { lineGap: 2 });

doc.rect(M, 250, 380, 212).fill(BLUE);
label("Left side — the need", M + 28, 278, PAPER);
sans(13, PAPER).text(
  "A landowner, farmer or builder books a survey of their plot. They pin the land, pick the survey type, pick a surveyor, book a slot, track the status, and receive the survey report inside the app.",
  M + 28,
  300,
  { width: 324, lineGap: 5 },
);

doc.rect(M + 416, 250, 380, 212).fill(OCHRE);
label("Right side — the app", M + 444, 278, PAPER);
sans(13, PAPER).text(
  "A groundwater survey expert lists their practice. They register, build a profile with qualification, equipment and experience, set service districts and rates, accept requests, open the job card, upload the report and close the job.",
  M + 444,
  300,
  { width: 324, lineGap: 5 },
);

body(
  "The app is live. jaladhaaraapp.in · Play Store: com.jaladhaara.userapp",
  M,
  200,
  620,
  INK,
  11,
);
pageNo("02");

// ── 3. The landowner journey ──────────────────────────────────────────────────
page(BLUE);
label("The landowner journey", M, M, PAPER);
serif(44, PAPER).text("Pin the land.\nGet the report.", M, M + 26, { lineGap: 2 });

const landowner = [
  ["01", "Pin the land", "Drop a pin on the plot. No address needed."],
  ["02", "Pick survey type", "The kind of groundwater survey the plot needs."],
  ["03", "Pick a surveyor", "Qualification, equipment, experience, district, rate."],
  ["04", "Book a slot", "A date and a time, confirmed in the app."],
  ["05", "Track status", "Requested, accepted, on site, report pending, delivered."],
  ["06", "Receive the report", "The survey report arrives in-app."],
];

landowner.forEach(([n, title, note], i) => {
  const x = M + (i % 3) * 282;
  const y = 266 + Math.floor(i / 3) * 112;
  serif(26, PAPER).fillOpacity(0.45).text(n!, x, y);
  doc.fillOpacity(1);
  sans(14, PAPER, true).text(title!, x + 44, y + 4, { width: 210 });
  sans(10, PAPER).fillOpacity(0.82).text(note!, x + 44, y + 24, { width: 210, lineGap: 3 });
  doc.fillOpacity(1);
});
pageNo("03");

// ── 4. The surveyor journey ───────────────────────────────────────────────────
page(OCHRE);
label("The surveyor journey", M, M, PAPER);
serif(44, PAPER).text("List the practice.\nClose the job.", M, M + 26, { lineGap: 2 });

const surveyor = [
  ["01", "Register", "A survey expert signs up as a practice."],
  ["02", "Build the profile", "Qualification, equipment, years of experience."],
  ["03", "Set districts & rates", "Where they work and what they charge."],
  ["04", "Accept requests", "Incoming booking requests, accepted or declined."],
  ["05", "Open the job card", "The job on site, with the plot and the slot."],
  ["06", "Upload & close", "Upload the report, close the job, get paid."],
];

surveyor.forEach(([n, title, note], i) => {
  const x = M + (i % 3) * 282;
  const y = 266 + Math.floor(i / 3) * 112;
  serif(26, PAPER).fillOpacity(0.45).text(n!, x, y);
  doc.fillOpacity(1);
  sans(14, PAPER, true).text(title!, x + 44, y + 4, { width: 210 });
  sans(10, PAPER).fillOpacity(0.82).text(note!, x + 44, y + 24, { width: 210, lineGap: 3 });
  doc.fillOpacity(1);
});
pageNo("04");

// ── 5. Colour ─────────────────────────────────────────────────────────────────
page(PAPER);
label("Colour", M, M, INK);
serif(40, INK).text("One accent per creative.\nNever both in one frame.", M, M + 26, { lineGap: 2 });

const swatches: [string, string, string][] = [
  [BLUE, "#11576B", "Water blue — the landowner side"],
  [OCHRE, "#A8572B", "Earth ochre — the surveyor side"],
  [PAPER, "#F4F1EA", "Paper — the ground of every frame"],
  [INK, "#1A1A18", "Text — all copy, both sides"],
];

swatches.forEach(([hex, code, note], i) => {
  const x = M + i * 212;
  doc.rect(x, 262, 184, 140).fill(hex);
  if (hex === PAPER) doc.rect(x, 262, 184, 140).lineWidth(1).stroke("#D8D2C6");
  sans(13, INK, true).text(code, x, 416);
  sans(10, INK).fillOpacity(0.7).text(note!, x, 434, { width: 184, lineGap: 3 });
  doc.fillOpacity(1);
});

body(
  "The only exception is A3, where the split between the two sides is itself the idea, and both accents appear in one frame.",
  M,
  486,
  700,
  INK,
  11,
);
pageNo("05");

// ── 6. Type ───────────────────────────────────────────────────────────────────
page(PAPER);
label("Type", M, M, INK);
serif(40, INK).text("The question is set large.\nThe answer is set small.", M, M + 26, { lineGap: 2 });

doc.rect(M, 254, 384, 210).fill(PAPER).lineWidth(1).stroke("#D8D2C6");
label("Spoken or asked — serif, large", M + 24, 278, INK);
serif(34, INK).text("Is there water\nunder this land?", M + 24, 300, { lineGap: 2 });

doc.rect(M + 416, 254, 384, 210).fill(INK);
label("App output — sans, small", M + 440, 278, PAPER);
sans(13, PAPER, true).text("Survey booked", M + 440, 302);
sans(11, PAPER).fillOpacity(0.75).text(
  "Thu 14 Dec, 9:00 AM\nSurveyor: assigned\nStatus: confirmed\nReport: pending",
  M + 440,
  324,
  { lineGap: 5 },
);
doc.fillOpacity(1);

body(
  "The human line is always the serif. Anything the app itself says — a status, a confirmation, a field, a rate — is always the sans, and always smaller than the line it answers.",
  M,
  486,
  760,
  INK,
  11,
);
pageNo("06");

// ── 7. Layout ─────────────────────────────────────────────────────────────────
page(PAPER);
label("Layout", M, M, INK);
serif(40, INK).text("Split frame. Left is the problem,\nright is the screen.", M, M + 26, {
  lineGap: 2,
});

// Diagram: the split frame itself.
const dx = M;
const dy = 258;
const dw = 760;
const dh = 196;
doc.rect(dx, dy, dw / 2, dh).fill(BLUE);
doc.rect(dx + dw / 2, dy, dw / 2, dh).fill(PAPER);
doc.rect(dx + dw / 2, dy, dw / 2, dh).lineWidth(1).stroke("#D8D2C6");

label("Left — the need", dx + 28, dy + 28, PAPER);
serif(26, PAPER).text("Open land.\nA question.\nA job request.", dx + 28, dy + 50, { lineGap: 2 });

label("Right — the app doing it", dx + dw / 2 + 28, dy + 28, INK);
sans(12, INK, true).text("Booking confirmed", dx + dw / 2 + 28, dy + 52);
sans(12, INK, true).text("Profile listed", dx + dw / 2 + 28, dy + 76);
sans(12, INK, true).text("Report delivered", dx + dw / 2 + 28, dy + 100);
sans(10, INK).fillOpacity(0.6).text(
  "Always a real screen of the live app.",
  dx + dw / 2 + 28,
  dy + 134,
  { width: 300 },
);
doc.fillOpacity(1);

body(
  "Left is the need, spoken or shown. Right is the app doing it. Every creative closes on the app name and exactly one action: install, book, or get listed.",
  M,
  486,
  760,
  INK,
  11,
);
pageNo("07");

// ── 8. Video ──────────────────────────────────────────────────────────────────
page(PAPER);
label("Video", M, M, INK);
serif(40, INK).text("One step per video.\nNo voice-over, ever.", M, M + 26, { lineGap: 2 });

doc.rect(M, 256, 368, 208).fill(INK);
label("Feature videos", M + 26, 280, PAPER);
sans(12, PAPER).fillOpacity(0.86).text(
  "A real screen recording of the live app. Finger visible. Captions burned in. No voice-over. One step per video — then one recap per side, running the whole journey end to end.",
  M + 26,
  302,
  { width: 316, lineGap: 5 },
);
doc.fillOpacity(1);

doc.rect(M + 400, 256, 368, 208).fill(PAPER).lineWidth(1.5).stroke(OCHRE);
label("Launch intro video", M + 426, 280, OCHRE);
sans(12, INK).text(
  "The market-introduction film is AI-generated, and that is approved for this launch only. It introduces the two sides and the idea; it does not depict app screens. Screens stay real.",
  M + 426,
  302,
  { width: 316, lineGap: 5 },
);

body(
  "Both rules hold at once: the intro film may be generated, and anything that shows the product must be a recording of the product.",
  M,
  486,
  760,
  INK,
  11,
);
pageNo("08");

// ── 9. Never ──────────────────────────────────────────────────────────────────
page(INK);
label("Never", M, M, PAPER);
serif(44, PAPER).text("Three things that are\nnot ours to say.", M, M + 26, { lineGap: 2 });

const nevers: [string, string][] = [
  [
    "No claim about what a survey will find",
    "The app books the survey. The surveyor makes the findings. Nothing we publish may promise water, depth, yield or success — in copy, in a caption, or implied by an image.",
  ],
  [
    "No animated mock-ups of screens that don't exist",
    "Every screen shown is a screen in the live app. No invented features, no aspirational UI, no motion graphics standing in for a product state.",
  ],
  [
    "No stock photography of farmers",
    "No smiling-at-camera agricultural stock, no posed turbans in golden fields, no hands-in-soil clichés. Real land, real sites, or nothing.",
  ],
];

nevers.forEach(([title, note], i) => {
  const x = M + i * 282;
  doc.rect(x, 262, 36, 3).fill(OCHRE);
  sans(15, PAPER, true).text(title!, x, 284, { width: 250, lineGap: 3 });
  sans(10.5, PAPER).fillOpacity(0.74).text(note!, x, 336, { width: 250, lineGap: 5 });
  doc.fillOpacity(1);
});
pageNo("09");

// ── 10. The current campaign ──────────────────────────────────────────────────
page(PAPER);
label("The campaign now running", M, M, INK);
serif(52, INK).text("Find Water. Get Found.", M, M + 26);
rule(M, M + 96, 160, BLUE);
rule(M + 160, M + 96, 160, OCHRE);

body(
  "The market-introduction campaign. The app is live. The objective is to fill both sides at once: bookings from landowners on the left, listings from surveyors on the right. The line splits along the same seam as the layout — Find Water is the landowner's half, Get Found is the surveyor's half.",
  M,
  M + 124,
  520,
  INK,
  12,
);

label("Deliverables in market", M, 352, INK);
sans(12, INK).text(
  "An introduction video (AI-generated) · An introduction carousel · A set of images for the app listing",
  M,
  372,
  { width: 520, lineGap: 5 },
);

label("The device being used", M + 560, 352, INK);
sans(12, INK).text(
  "The split frame, the two-accent colour rule, the serif question answered by the sans screen, and the closing app name with one action.",
  M + 560,
  372,
  { width: 240, lineGap: 5 },
);
pageNo("10");

// ── 11. Contact ───────────────────────────────────────────────────────────────
page(PAPER);
doc.rect(0, 0, W, 8).fill(BLUE);
doc.rect(W / 2, 0, W / 2, 8).fill(OCHRE);

serif(40, INK).text("Jaladhaara", M, H / 2 - 80);
body("A Prometrix product, by Eyas Ventures.", M, H / 2 - 24, 420, INK, 12);

sans(11, INK).fillOpacity(0.72).text(
  "prometrix.ai\nsales@prometrix.ai\n+91 97180 53264\nEyas Ventures, Noida Sector 16, Delhi NCR",
  M,
  H / 2 + 12,
  { lineGap: 5 },
);
doc.fillOpacity(1);

sans(11, INK).fillOpacity(0.72).text(
  "jaladhaaraapp.in\nPlay Store: com.jaladhaara.userapp",
  W - M - 300,
  H / 2 + 12,
  { width: 300, align: "right", lineGap: 5 },
);
doc.fillOpacity(1);

doc.end();

await new Promise<void>((resolve, reject) => {
  out.on("finish", () => resolve());
  out.on("error", reject);
});

console.log("wrote decks/jaladhaara.pdf");

export type { Align };
