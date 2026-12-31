import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import PDFDocument from "pdfkit";
import {
  cadence,
  formatWhen,
  longDate,
  monthOf,
  periodLong,
  periodShort,
  weeksOfMonth,
  whenKey,
} from "./dates.ts";
import type { Asset, Plan, PlanWeek, When } from "./schema.ts";

/**
 * A monthly plan, typeset — or one of the weekly plans that came before.
 *
 * Deterministic and free: no model is involved here, so a plan can be edited
 * by hand and re-rendered as often as anyone likes. The layout is measured off
 * the weekly plans the agency sent — A4, a navy cover block, teal rules,
 * a checklist page, then the asset briefs — so a month reads as the same
 * document the clients already know. A month lists its weeks on the cover
 * and groups its briefs under the week they go out in.
 *
 * Every block is measured before it is drawn, and a block that would not fit
 * starts a new page whole. A brief split across two pages is the thing a
 * reader notices first.
 */

// ── the agency's own identity, from house/agency.json ──────────────────────

export type Agency = {
  wordmark: string;
  wordmarkSuffix: string;
  preparedBy: string;
  contact: string;
};

const DEFAULT_AGENCY: Agency = {
  wordmark: "PROMETRIX",
  wordmarkSuffix: ".AI",
  preparedBy: "Eyas Ventures / Prometrix.ai",
  contact: "sales@prometrix.ai · prometrix.ai",
};

export async function loadAgency(): Promise<Agency> {
  const file = path.join(process.env.HOUSE_DIR ?? "house", "agency.json");
  try {
    return { ...DEFAULT_AGENCY, ...JSON.parse(await readFile(file, "utf8")) };
  } catch {
    return DEFAULT_AGENCY;
  }
}

// ── palette and page ───────────────────────────────────────────────────────

export const NAVY = "#1D2B4D";
export const TEAL = "#1F7A6E";
export const INK = "#1E2433";
export const GREY = "#6F7A8E";
export const PALE = "#97A3B8";
export const COVER_SUB = "#B7C1D3";
export const TILE = "#EAEFF2";
export const RULE = "#D9DFE6";
const BOX = "#7F8A9C";

export const W = 595.28;
export const H = 841.89;
export const M = 46;
export const CW = W - M * 2;
/** Where content stops; below it is the footer. */
export const FLOOR = H - 62;
const LABEL_COL = 86;

// ── fonts ──────────────────────────────────────────────────────────────────

export type Face = "regular" | "semibold" | "bold" | "heavy" | "italic";

/**
 * Inter if it has been dropped into fonts/ (it is what the plans are set in),
 * then Segoe UI on Windows, then the PDF built-ins. Segoe and the built-ins
 * are close enough to review with; Inter is what should go to a client.
 */
export function resolveFonts(): Record<Face, string> {
  const candidates: Record<Face, string[]> = {
    regular: ["fonts/Inter-Regular.ttf", "C:/Windows/Fonts/segoeui.ttf"],
    semibold: ["fonts/Inter-SemiBold.ttf", "C:/Windows/Fonts/seguisb.ttf"],
    bold: ["fonts/Inter-Bold.ttf", "C:/Windows/Fonts/segoeuib.ttf"],
    heavy: ["fonts/Inter-ExtraBold.ttf", "fonts/Inter-Bold.ttf", "C:/Windows/Fonts/segoeuib.ttf"],
    italic: ["fonts/Inter-Italic.ttf", "C:/Windows/Fonts/segoeuii.ttf"],
  };
  const builtin: Record<Face, string> = {
    regular: "Helvetica",
    semibold: "Helvetica-Bold",
    bold: "Helvetica-Bold",
    heavy: "Helvetica-Bold",
    italic: "Helvetica-Oblique",
  };
  const out = {} as Record<Face, string>;
  for (const face of Object.keys(candidates) as Face[]) {
    out[face] = candidates[face].find((f) => existsSync(f)) ?? builtin[face];
  }
  return out;
}

// ── the document ───────────────────────────────────────────────────────────

export type Style = {
  face?: Face;
  size?: number;
  color?: string;
  spacing?: number;
  lineGap?: number;
  width?: number;
  align?: "left" | "right" | "center";
};

class Writer {
  doc: PDFKit.PDFDocument;
  y = 0;
  page = 0;
  private fonts = resolveFonts();
  private plan: Plan;
  private agency: Agency;
  /** "2027-01" in a monthly plan, so dates outside it carry their month. */
  private month: string | undefined;

  // Plain fields, not parameter properties: node's type stripping, which the
  // CLI runs under, refuses TypeScript that has to be compiled rather than erased.
  constructor(plan: Plan, agency: Agency) {
    this.plan = plan;
    this.agency = agency;
    this.month = plan.period.kind === "month" ? monthOf(plan.period.start) : undefined;
    this.doc = new PDFDocument({
      size: "A4",
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
      autoFirstPage: false,
      bufferPages: true,
      info: {
        Title: `${plan.client.name} — ${cadence(plan.period)} Plan — ${periodShort(plan.period)}`,
        Author: agency.preparedBy,
      },
    });
    for (const [face, file] of Object.entries(this.fonts)) {
      this.doc.registerFont(face, file);
    }
  }

  private when(w: When): string {
    return formatWhen(w, this.month);
  }

  private get isMonth(): boolean {
    return this.plan.period.kind === "month";
  }

  /** "MONTH" or "WEEK", for labels that name the period. */
  private get unit(): string {
    return this.isMonth ? "month" : "week";
  }

  private set(s: Style): void {
    this.doc
      .font(s.face ?? "regular")
      .fontSize(s.size ?? 9)
      .fillColor(s.color ?? INK);
  }

  private opts(s: Style): PDFKit.Mixins.TextOptions {
    return {
      width: s.width ?? CW,
      align: s.align ?? "left",
      characterSpacing: s.spacing ?? 0,
      lineGap: s.lineGap ?? 2,
    };
  }

  height(text: string, s: Style): number {
    this.set(s);
    return this.doc.heightOfString(text, this.opts(s));
  }

  width(text: string, s: Style): number {
    this.set(s);
    return this.doc.widthOfString(text, { characterSpacing: s.spacing ?? 0 });
  }

  text(text: string, x: number, y: number, s: Style): number {
    this.set(s);
    const o = this.opts(s);
    const h = this.doc.heightOfString(text, o);
    this.doc.text(text, x, y, o);
    return h;
  }

  /** Several styles on one line, left to right. Returns the x it ended at. */
  run(parts: { text: string; style: Style }[], x: number, y: number): number {
    let cx = x;
    for (const p of parts) {
      this.set(p.style);
      this.doc.text(p.text, cx, y, {
        lineBreak: false,
        characterSpacing: p.style.spacing ?? 0,
      });
      cx += this.width(p.text, p.style);
    }
    return cx;
  }

  rule(y: number, color = RULE, weight = 0.7, x = M, width = CW): void {
    this.doc.rect(x, y, width, weight).fill(color);
  }

  box(x: number, y: number, size = 8.5): void {
    this.doc.lineWidth(0.8).rect(x, y, size, size).stroke(BOX);
  }

  label(text: string, x: number, y: number, color = NAVY, size = 6.6): number {
    return this.text(text.toUpperCase(), x, y, {
      face: "bold",
      size,
      color,
      spacing: 2,
      width: LABEL_COL - 8,
    });
  }

  private wordmark(y: number, size: number): void {
    this.run(
      [
        { text: this.agency.wordmark, style: { face: "bold", size, color: NAVY, spacing: size * 0.38 } },
      ],
      M,
      y,
    );
    // The spacing after the last letter is not counted in its width, so the
    // suffix is placed by measure rather than run on.
    const end = M + this.width(this.agency.wordmark, { face: "bold", size, spacing: size * 0.38 });
    this.run(
      [{ text: this.agency.wordmarkSuffix, style: { face: "regular", size, color: NAVY, spacing: 0.4 } }],
      end + size * 0.75,
      y,
    );
  }

  /** The running header on every page after the cover. */
  newPage(): void {
    this.doc.addPage();
    this.page += 1;
    if (this.page === 1) return;
    this.wordmark(36, 7.2);
    const p = this.plan.period;
    const span = periodShort(p);
    const which = p.number ? `${this.unit.toUpperCase()} ${p.number} (${span})` : span;
    this.text(
      `${this.plan.client.name.toUpperCase()} · ${cadence(p).toUpperCase()} PLAN · ${which}`,
      M,
      36.5,
      { size: 6.6, color: GREY, spacing: 1.5, align: "right" },
    );
    this.y = 74;
  }

  /** Start a new page unless `need` points still fit on this one. */
  ensure(need: number): void {
    if (this.y + need > FLOOR) this.newPage();
  }

  // ── page 1 ───────────────────────────────────────────────────────────────

  cover(): void {
    const p = this.plan;
    this.newPage();
    this.wordmark(52, 8.6);
    this.rule(79, TEAL, 1.3);

    // The navy block grows with its text, so it is laid out first and drawn
    // behind afterwards.
    const top = 105;
    const pad = 34;
    const inner = CW - pad * 2;
    const blocks: { text: string; style: Style; gapBefore: number }[] = [
      { text: `${cadence(p.period).toUpperCase()} PLAN`, style: { face: "semibold", size: 6.8, color: PALE, spacing: 2.4 }, gapBefore: 0 },
      { text: p.client.name, style: { face: "bold", size: 26, color: "#FFFFFF", lineGap: 0 }, gapBefore: 8 },
      { text: p.client.descriptor, style: { size: 10.5, color: COVER_SUB }, gapBefore: 6 },
      { text: "CAMPAIGN", style: { face: "semibold", size: 6.8, color: PALE, spacing: 2.4 }, gapBefore: 22 },
      { text: p.campaign.line, style: { face: "bold", size: 13, color: "#FFFFFF" }, gapBefore: 10 },
      { text: p.campaign.focus, style: { face: "italic", size: 9, color: COVER_SUB, lineGap: 3.5 }, gapBefore: 8 },
      { text: this.unit.toUpperCase(), style: { face: "semibold", size: 6.8, color: PALE, spacing: 2.4 }, gapBefore: 22 },
      {
        text:
          (p.period.number ? `${this.isMonth ? "Month" : "Week"} ${p.period.number} · ` : "") +
          periodLong(p.period),
        style: { face: "bold", size: 11.5, color: "#FFFFFF" },
        gapBefore: 10,
      },
    ];
    let blockH = 36;
    for (const b of blocks) {
      blockH += b.gapBefore + this.height(b.text, { ...b.style, width: inner });
    }
    blockH += 32;
    this.doc.rect(M, top, CW, blockH).fill(NAVY);
    let y = top + 36;
    for (const b of blocks) {
      y += b.gapBefore;
      y += this.text(b.text, M + pad, y, { ...b.style, width: inner });
    }

    // Channel tiles, then the total.
    y = top + blockH + 19;
    const tiles = [
      ...p.channels.map((c, i) => ({
        n: String(i + 1).padStart(2, "0"),
        name: c.tileName,
        sub: c.summary,
      })),
      { n: "—", name: "Total", sub: totalLine(p) },
    ];
    // Up to six tiles sit in one row; a month with more channels — GBP, a
    // website, special work beside the regular content — takes two shorter
    // rows, so no tile is too narrow for its name and the cover still fits
    // one page. Each row is as tall as its tallest tile, so a name or a line
    // that wraps does not run into the next.
    const twoRows = tiles.length > 6;
    const perRow = twoRows ? Math.ceil(tiles.length / 2) : tiles.length;
    const tw = CW / perRow;
    const top0 = twoRows ? 14 : 20;
    const nameAt = twoRows ? 33 : 43;
    const nameStyle: Style = { face: "semibold", size: 8.6, color: INK, width: tw - 18 };
    const subStyle: Style = { size: 7.2, color: GREY, width: tw - 18 };
    for (let r = 0; r * perRow < tiles.length; r++) {
      const row = tiles.slice(r * perRow, (r + 1) * perRow);
      const tileH = Math.max(
        twoRows ? 58 : 76,
        ...row.map((t) => nameAt + this.height(t.name, nameStyle) + 2 + this.height(t.sub, subStyle) + 10),
      );
      this.doc.rect(M, y, CW, tileH).fill(TILE);
      row.forEach((t, i) => {
        const x = M + i * tw;
        this.doc.rect(x, y, 2, tileH).fill(TEAL);
        this.text(t.n, x + 13, y + top0, { face: "bold", size: 12, color: NAVY, width: tw - 20 });
        const nameH = this.text(t.name, x + 13, y + nameAt, nameStyle);
        this.text(t.sub, x + 13, y + nameAt + nameH + 2, subStyle);
      });
      y += tileH + (r * perRow + perRow < tiles.length ? 5 : 0);
    }
    y += twoRows ? 20 : 26;

    // What goes out, in date order: every asset in a week, the weeks in a
    // month, whose assets follow under each week's heading.
    this.text(this.isMonth ? "THE MONTH, WEEK BY WEEK" : "GOING OUT THIS WEEK", M, y, {
      face: "semibold",
      size: 6.8,
      color: NAVY,
      spacing: 2.4,
    });
    y += 24;
    const dateCol = 92;
    const rows: { when: string; parts: { text: string; style: Style }[] }[] = this.isMonth
      ? this.weeks().map((w, i) => {
          const n = this.assetsIn(w).length;
          return {
            when: formatWhen({ dates: [w.start, w.end], range: true, time: null }, this.month),
            parts: [
              { text: `Week ${i + 1}`, style: { face: "bold", size: 8.6, color: INK } },
              { text: w.theme ? ` — ${w.theme}` : "", style: { size: 8.6, color: INK } },
              { text: ` · ${n} ${n === 1 ? "asset" : "assets"}`, style: { size: 8.6, color: PALE } },
            ],
          };
        })
      : [...p.assets]
          .sort((a, b) => whenKey(a.when).localeCompare(whenKey(b.when)))
          .map((a) => ({
            when: this.when(a.when),
            parts: [
              { text: a.label, style: { face: "bold", size: 8.6, color: INK } },
              { text: ` — ${a.title}`, style: { size: 8.6, color: INK } },
              { text: ` · ${a.platform}`, style: { size: 8.6, color: PALE } },
            ],
          }));
    // The cover is one page, always. A long week gives up air between its
    // rows first; if that is not enough — a month with many channels takes a
    // second row of tiles — the rows' type steps down a little, rather than
    // running into the facts below or off the bottom, which pdfkit would
    // answer by quietly starting a page per line.
    const factsH = 46;
    const room = H - 50 - factsH - 14 - y;
    const measure = (size: number) =>
      rows.map((r) => this.height(r.parts.map((x) => x.text).join(""), { size, width: CW - dateCol }));
    let rowSize = 8.6;
    let heights = measure(rowSize);
    while (rowSize > 7.4 && heights.reduce((a, b) => a + b, 0) + rows.length * 10 > room) {
      rowSize = Math.round((rowSize - 0.3) * 10) / 10;
      heights = measure(rowSize);
    }
    if (rowSize !== 8.6) {
      for (const r of rows) for (const part of r.parts) part.style = { ...part.style, size: rowSize };
    }
    const text = heights.reduce((a, b) => a + b, 0);
    const rowPad = Math.max(4, Math.min(9.5, (room - text) / Math.max(1, rows.length) / 2));
    for (const [i, r] of rows.entries()) {
      const h = heights[i]!;
      this.text(r.when, M, y, { face: "bold", size: 8.4, color: INK, width: dateCol - 6 });
      this.richLine(r.parts.filter((x) => x.text), M + dateCol, y, CW - dateCol);
      y += h + rowPad;
      this.rule(y);
      y += rowPad + 2;
    }

    // Who, when, what for.
    y = Math.min(y + 14, H - 50 - factsH);
    const colW = CW / 3;
    const facts: [string, string][] = [
      ["PREPARED BY", this.agency.preparedBy],
      ["ISSUED", longDate(p.period.start)],
      ["OBJECTIVE", p.objective],
    ];
    facts.forEach(([k, v], i) => {
      this.text(k, M + i * colW, y, { face: "semibold", size: 6.6, color: GREY, spacing: 2.2, width: colW - 10 });
      this.text(v, M + i * colW, y + 16, { face: "bold", size: 9.2, color: INK, width: colW - 12 });
    });

    this.text(this.agency.contact, M, H - 38, { size: 6.8, color: PALE, align: "right" });
  }

  /**
   * One wrapped line in several styles. pdfkit's `continued` keeps the wrap
   * width only if it is given on the first part, which is why this exists.
   */
  richLine(parts: { text: string; style: Style }[], x: number, y: number, width: number): void {
    parts.forEach((p, i) => {
      this.set(p.style);
      const last = i === parts.length - 1;
      if (i === 0) {
        this.doc.text(p.text, x, y, { width, continued: !last, lineGap: 2 });
      } else {
        this.doc.text(p.text, { continued: !last, lineGap: 2 });
      }
    });
  }

  // ── page 2: the checklist and the creative ──────────────────────────────

  sectionTitle(title: string, sub?: string): void {
    this.y += this.text(title, M, this.y, { face: "heavy", size: 17, color: NAVY, lineGap: 0 });
    if (sub) {
      this.y += 4;
      this.y += this.text(sub, M, this.y, { size: 8.6, color: GREY });
    }
    this.y += 12;
  }

  checkRow(text: string, when: string): void {
    const dateW = 104;
    // Measured with its dates: a step that recurs on several days can wrap
    // in the margin, and the row has to grow with it rather than overlap.
    const h = Math.max(
      this.height(text, { size: 8.8, width: CW - 21 - dateW - 8 }),
      this.height(when, { size: 8.2, width: dateW, align: "right" }),
    );
    this.ensure(h + 16);
    this.box(M, this.y + 1);
    this.text(text, M + 21, this.y, { size: 8.8, color: INK, width: CW - 21 - dateW - 8 });
    this.text(when, M + CW - dateW, this.y + 0.5, { size: 8.2, color: TEAL, width: dateW, align: "right" });
    this.y += h + 3.5;
    this.rule(this.y);
    this.y += 5;
  }

  /** The page the checklist opens on: the briefs want one of their own after it. */
  private glancePage = 0;

  glance(): void {
    this.newPage();
    this.glancePage = this.page;
    this.sectionTitle("AT A GLANCE", `This ${this.unit}'s checklist. Briefs for each asset follow.`);
    this.plan.channels.forEach((c, i) => {
      this.ensure(44);
      this.run(
        [
          { text: String(i + 1).padStart(2, "0"), style: { face: "bold", size: 10.5, color: TEAL } },
          { text: `  ${c.name}`, style: { face: "bold", size: 10.5, color: NAVY } },
        ],
        M,
        this.y,
      );
      this.y += 20;
      const items = [...c.checklist].sort((a, b) => whenKey(a.when).localeCompare(whenKey(b.when)));
      for (const item of items) this.checkRow(item.task, this.when(item.when));
      this.y += 8;
    });
  }

  /** A label column and a text column, ruled between rows. */
  table(rows: { label: string; text: string }[], topRule = true): void {
    if (topRule) this.rule(this.y);
    this.y += 6;
    for (const r of rows) {
      const h = Math.max(
        this.height(r.label.toUpperCase(), { face: "bold", size: 6.6, spacing: 2, width: LABEL_COL - 8 }),
        this.height(r.text, { size: 8.8, width: CW - LABEL_COL, lineGap: 2 }),
      );
      this.ensure(h + 16);
      this.label(r.label, M, this.y + 1.5);
      this.text(r.text, M + LABEL_COL, this.y, { size: 8.8, color: INK, width: CW - LABEL_COL, lineGap: 2 });
      this.y += h + 5;
      this.rule(this.y);
      this.y += 6;
    }
  }

  creative(): void {
    const c = this.plan.creative;
    const quoted = `“${c.headline.replace(/^["“]|["”]$/g, "")}”`;
    const need =
      this.height(quoted, { face: "bold", size: 13 }) +
      this.height(c.body, { size: 9, lineGap: 3.2 }) +
      90;
    this.y += 10;
    this.ensure(need);
    this.sectionTitle("THE CREATIVE");
    this.y -= 4;
    this.y += this.text(quoted, M, this.y, { face: "bold", size: 13, color: NAVY });
    this.y += 4;
    this.y += this.text(c.subline, M, this.y, { face: "italic", size: 8.8, color: TEAL });
    this.y += 10;
    this.y += this.text(c.body, M, this.y, { size: 9, color: INK, lineGap: 3.2 });
    this.y += 14;
    this.table(c.rules);
  }

  // ── page 3 on: the briefs ────────────────────────────────────────────────

  private metaLine(a: Asset, y: number): void {
    const k: Style = { face: "bold", size: 6.4, color: NAVY, spacing: 1.4 };
    const v: Style = { size: 7.8, color: GREY };
    let x = M;
    for (const [key, value] of [
      ["SLOT", this.when(a.when)],
      ["PLATFORM", a.platform],
      ["METRIC", a.metric],
    ] as const) {
      // The smaller label is dropped to share the value's baseline.
      x = this.run([{ text: key, style: k }], x, y + 1.6);
      x = this.run([{ text: `  ${value}`, style: v }], x, y) + 22;
    }
  }

  /**
   * A brief's rows: its own fields, then the image model's prompt where the
   * asset has one. It is shown because it is the line that actually draws the
   * picture — the one place a reader can see what the model was asked for, and
   * the only part of the brief they can change and get a different frame.
   */
  private rows(a: Asset): { label: string; text: string }[] {
    const rows = a.fields.map((f) => ({ label: f.label, text: f.text }));
    if (a.imagePrompt?.trim()) rows.push({ label: "Image prompt", text: a.imagePrompt.trim() });
    return rows;
  }

  private briefHeight(a: Asset): number {
    let h = 2 + 9 + this.height(`${a.code}  ${a.label} — ${a.title}`, { face: "bold", size: 10.5 }) + 8 + 12 + 7;
    for (const f of this.rows(a)) {
      h +=
        Math.max(
          this.height(f.label.toUpperCase(), { face: "bold", size: 6.6, spacing: 2, width: LABEL_COL - 8 }),
          this.height(f.text, { size: 8.8, width: CW - LABEL_COL, lineGap: 2 }),
        ) + 11;
    }
    h += this.height(a.doneWhen, { size: 8.4, width: CW - 92 }) + 16 + 14;
    return h;
  }

  brief(a: Asset): void {
    this.ensure(this.briefHeight(a));
    this.rule(this.y, NAVY, 1.8);
    this.y += 10;
    const titleStyle: Style = { face: "bold", size: 10.5, color: NAVY };
    const titleH = this.height(`${a.code}  ${a.label} — ${a.title}`, titleStyle);
    this.richLine(
      [
        { text: a.code, style: { ...titleStyle, color: TEAL } },
        { text: `  ${a.label} — ${a.title}`, style: titleStyle },
      ],
      M,
      this.y,
      CW,
    );
    this.y += titleH + 7;
    this.metaLine(a, this.y);
    this.y += 12;
    this.table(this.rows(a), true);
    // The test for finished, on its own band so it is the last thing read.
    this.y -= 2;
    const doneW = CW - 92;
    const h = this.height(a.doneWhen, { size: 8.4, width: doneW });
    this.doc.rect(M, this.y, CW, h + 14).fill(TILE);
    this.text("DONE WHEN", M + 9, this.y + 8, { face: "bold", size: 6.4, color: TEAL, spacing: 2, width: 80 });
    this.text(a.doneWhen, M + 82, this.y + 7, { size: 8.4, color: INK, width: doneW });
    this.y += h + 14 + 14;
  }

  briefs(): void {
    // The briefs open on a page of their own, as they do in the plans this
    // copies: unless the creative already ran over onto a page of its own,
    // in which case that page is the briefs' to fill rather than an orphan
    // holding two rows of a table.
    const first = this.plan.assets[0];
    const need = 60 + (first ? this.briefHeight(first) : 0);
    if (this.page <= this.glancePage || this.y + need > FLOOR) this.newPage();
    else this.y += 18;
    this.sectionTitle("ASSET BRIEFS", "What each piece is, what it says, and when it counts as done.");
    if (!this.isMonth) {
      for (const a of this.plan.assets) this.brief(a);
      return;
    }
    // A month's briefs go under the week they go out in, each heading kept
    // with the first brief below it.
    this.weeks().forEach((w, i) => {
      const assets = this.assetsIn(w);
      if (assets.length === 0) return;
      const headH = 40 + (w.theme ? this.height(w.theme, { face: "bold", size: 12 }) : 0);
      if (i > 0) this.y += 6;
      this.ensure(headH + this.briefHeight(assets[0]!));
      const span = formatWhen({ dates: [w.start, w.end], range: true, time: null }, this.month);
      this.y += this.text(`WEEK ${i + 1} · ${span.toUpperCase()}`, M, this.y, {
        face: "bold",
        size: 6.8,
        color: TEAL,
        spacing: 2.2,
      });
      if (w.theme) {
        this.y += 4;
        this.y += this.text(w.theme, M, this.y, { face: "bold", size: 12, color: NAVY, lineGap: 0 });
      }
      this.y += 14;
      for (const a of assets) this.brief(a);
    });
  }

  // ── a month's weeks ──────────────────────────────────────────────────────────────────────────────────────────────

  private weeksCache: PlanWeek[] | undefined;

  /**
   * The month's weeks as the plan gives them, or the calendar's if it gave
   * none. Kept once: assetsIn matches weeks by identity.
   */
  weeks(): PlanWeek[] {
    this.weeksCache ??=
      this.plan.weeks.length > 0
        ? this.plan.weeks
        : weeksOfMonth(monthOf(this.plan.period.start)).map((w) => ({ ...w, theme: "" }));
    return this.weeksCache;
  }

  /**
   * The assets that go out in a week, in date order. An asset belongs to the
   * week its first date falls in; one dated outside every week goes to the
   * nearest, so no brief is ever left out of the document.
   */
  assetsIn(week: PlanWeek): Asset[] {
    const weeks = this.weeks();
    const owner = (a: Asset): PlanWeek => {
      const d = [...a.when.dates].sort()[0]!;
      return (
        weeks.find((w) => d >= w.start && d <= w.end) ??
        (d < weeks[0]!.start ? weeks[0]! : weeks[weeks.length - 1]!)
      );
    };
    return this.plan.assets
      .filter((a) => owner(a) === week)
      .sort((a, b) => whenKey(a.when).localeCompare(whenKey(b.when)));
  }

  needed(): void {
    const items = this.plan.neededFromClient;
    if (items.length === 0) return;
    this.y += 6;
    // Kept whole: a heading and one row at the foot of a page, with the rest
    // overleaf, reads as a list of one.
    const rows = items.reduce(
      (sum, n) => sum + this.height(n.item, { size: 8.8, width: CW - 21 - 112 }) + 10.5,
      0,
    );
    this.ensure(Math.min(rows + 30, FLOOR - 74));
    // Monthly plans list what the client takes part in (approvals, shoots);
    // the weekly plans before them listed inputs to send.
    const heading = this.unit === "week" ? "Needed from the client this week" : `From the client this ${this.unit}`;
    this.y += this.text(heading, M, this.y, { face: "bold", size: 10.5, color: NAVY });
    this.y += 10;
    for (const n of items) this.checkRow(n.item, this.when(n.when));
  }

  /** Page numbers go on last, once the page count is known. */
  footers(): void {
    const range = this.doc.bufferedPageRange();
    for (let i = 1; i < range.count; i += 1) {
      this.doc.switchToPage(range.start + i);
      this.text(
        `Prepared by ${this.agency.preparedBy} · Confidential · Page ${i + 1}`,
        M,
        H - 33,
        { size: 6.6, color: GREY, align: "right" },
      );
    }
  }
}

/** "3 assets", or "6 deliverables" when some of them are reports rather than posts. */
export function totalLine(p: Plan): string {
  const n = p.assets.length;
  const reports = p.assets.some((a) => /report|audit/i.test(a.platform));
  return `${n} ${reports ? "deliverables" : n === 1 ? "asset" : "assets"}`;
}

export async function renderPlan(plan: Plan, agency?: Agency): Promise<Buffer> {
  const w = new Writer(plan, agency ?? (await loadAgency()));
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    w.doc.on("data", (c: Buffer) => chunks.push(c));
    w.doc.on("end", () => resolve(Buffer.concat(chunks)));
    w.doc.on("error", reject);
  });
  w.cover();
  w.glance();
  w.creative();
  w.briefs();
  w.needed();
  w.footers();
  w.doc.end();
  return done;
}
