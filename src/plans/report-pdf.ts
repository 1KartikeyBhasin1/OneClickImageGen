import PDFDocument from "pdfkit";
import { day, longDate, monthName, parseIso } from "./dates.ts";
import type { ClientReport, TaskLine } from "./report.ts";
import type { ReportData, ReportRow } from "./report-data.ts";
import {
  COVER_SUB,
  CW,
  FLOOR,
  GREY,
  H,
  INK,
  loadAgency,
  M,
  NAVY,
  PALE,
  resolveFonts,
  RULE,
  TEAL,
  TILE,
  W,
  type Agency,
  type Style,
} from "./render.ts";

/**
 * The internal monthly report as a PDF, in the plan PDFs' look: their
 * wordmark, navy cover block, tiles, section titles and footers. Built from
 * the same numbers as the Reports page (report-data.ts), so the two agree.
 * For the team only: every page says so.
 */

const RED = "#B3261E";
const AMBER = "#8F5600";
/** How many tasks a list prints before it points to the to-do for the rest. */
const LIST_MAX = 14;

const STATUS: Record<ClientReport["status"], { text: string; color: string }> = {
  behind: { text: "Behind", color: RED },
  slipping: { text: "Slipping", color: AMBER },
  "on-track": { text: "On track", color: TEAL },
  "not-started": { text: "Not started", color: GREY },
  done: { text: "Done", color: TEAL },
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Mon 5 Jan" */
function short(iso: string): string {
  return `${day(iso)} ${MONTHS[parseIso(iso).getUTCMonth()]}`;
}

function pct(n: number, of: number): string {
  return of ? `${Math.round((n / of) * 100)}%` : "–";
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function sum(rows: ReportRow[], f: (r: ClientReport) => number): number {
  return rows.reduce((n, r) => n + (r.report ? f(r.report) : 0), 0);
}

class ReportWriter {
  doc: PDFKit.PDFDocument;
  y = 0;
  page = 0;
  private fonts = resolveFonts();
  private data: ReportData;
  private agency: Agency;

  constructor(data: ReportData, agency: Agency) {
    this.data = data;
    this.agency = agency;
    this.doc = new PDFDocument({
      size: "A4",
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
      autoFirstPage: false,
      bufferPages: true,
      info: { Title: `Monthly report — ${monthName(data.month)} — internal`, Author: agency.preparedBy },
    });
    for (const [face, file] of Object.entries(this.fonts)) this.doc.registerFont(face, file);
  }

  // ── drawing helpers, as in the plan PDFs ─────────────────────────────────

  private set(s: Style): void {
    this.doc.font(s.face ?? "regular").fontSize(s.size ?? 9).fillColor(s.color ?? INK);
  }

  private opts(s: Style): PDFKit.Mixins.TextOptions {
    return { width: s.width ?? CW, align: s.align ?? "left", characterSpacing: s.spacing ?? 0, lineGap: s.lineGap ?? 2 };
  }

  private height(text: string, s: Style): number {
    this.set(s);
    return this.doc.heightOfString(text, this.opts(s));
  }

  private width(text: string, s: Style): number {
    this.set(s);
    return this.doc.widthOfString(text, { characterSpacing: s.spacing ?? 0 });
  }

  private text(text: string, x: number, y: number, s: Style): number {
    this.set(s);
    const o = this.opts(s);
    const h = this.doc.heightOfString(text, o);
    this.doc.text(text, x, y, o);
    return h;
  }

  /** One line that never wraps: cut with an ellipsis to fit `width`. */
  private line(text: string, x: number, y: number, s: Style & { width: number }): void {
    let t = text;
    while (t.length > 1 && this.width(t, s) > s.width) t = t.slice(0, -2).trimEnd() + "…";
    this.set(s);
    this.doc.text(t, x, y, { lineBreak: false, characterSpacing: s.spacing ?? 0, width: s.width, align: s.align ?? "left" });
  }

  private rule(y: number, color = RULE, weight = 0.7, x = M, width = CW): void {
    this.doc.rect(x, y, width, weight).fill(color);
  }

  private label(text: string, x: number, y: number, color = NAVY, width = 160): number {
    return this.text(text.toUpperCase(), x, y, { face: "bold", size: 6.6, color, spacing: 2, width });
  }

  private wordmark(y: number, size: number): void {
    const s: Style = { face: "bold", size, color: NAVY, spacing: size * 0.38 };
    this.set(s);
    this.doc.text(this.agency.wordmark, M, y, { lineBreak: false, characterSpacing: s.spacing });
    const end = M + this.width(this.agency.wordmark, s);
    this.set({ size, color: NAVY });
    this.doc.text(this.agency.wordmarkSuffix, end + size * 0.75, y, { lineBreak: false, characterSpacing: 0.4 });
  }

  private newPage(): void {
    this.doc.addPage();
    this.page += 1;
    if (this.page === 1) return;
    this.wordmark(36, 7.2);
    this.text(
      `MONTHLY REPORT · ${monthName(this.data.month).toUpperCase()} · AS OF ${short(this.data.today).toUpperCase()} · INTERNAL`,
      M,
      36.5,
      { size: 6.6, color: GREY, spacing: 1.5, align: "right" },
    );
    this.y = 74;
  }

  private ensure(need: number): void {
    if (this.y + need > FLOOR) this.newPage();
  }

  // ── page 1 ───────────────────────────────────────────────────────────────

  cover(): void {
    const { month, today, rows } = this.data;
    this.newPage();
    this.wordmark(52, 8.6);
    this.rule(79, TEAL, 1.3);

    const top = 105;
    const pad = 34;
    const inner = CW - pad * 2;
    const reported = rows.filter((r) => r.report && !r.hold);
    const held = rows.filter((r) => r.hold).length;
    const noPlan = rows.filter((r) => !r.report && !r.hold).length;
    const counted = [
      plural(reported.length, "client"),
      held ? `${held} on hold` : "",
      noPlan ? `${noPlan} without a plan` : "",
    ].filter(Boolean);
    const blocks: { text: string; style: Style; gapBefore: number }[] = [
      { text: "MONTHLY REPORT · INTERNAL", style: { face: "semibold", size: 6.8, color: PALE, spacing: 2.4 }, gapBefore: 0 },
      { text: monthName(month), style: { face: "bold", size: 26, color: "#FFFFFF", lineGap: 0 }, gapBefore: 8 },
      {
        text: `How every client's month is going against its plan, from the to-do. ${counted.join(" · ")}.`,
        style: { size: 10.5, color: COVER_SUB },
        gapBefore: 6,
      },
      { text: "AS OF", style: { face: "semibold", size: 6.8, color: PALE, spacing: 2.4 }, gapBefore: 22 },
      { text: longDate(today), style: { face: "bold", size: 13, color: "#FFFFFF" }, gapBefore: 10 },
      {
        text: "For the Prometrix team. Not to be sent to clients.",
        style: { face: "italic", size: 9, color: COVER_SUB, lineGap: 3.5 },
        gapBefore: 8,
      },
    ];
    let blockH = 36;
    for (const b of blocks) blockH += b.gapBefore + this.height(b.text, { ...b.style, width: inner });
    blockH += 32;
    this.doc.rect(M, top, CW, blockH).fill(NAVY);
    let y = top + 36;
    for (const b of blocks) {
      y += b.gapBefore;
      y += this.text(b.text, M + pad, y, { ...b.style, width: inner });
    }

    // The month in five numbers, as tiles like the plan cover's channels.
    const total = sum(reported, (r) => r.total);
    const done = sum(reported, (r) => r.done);
    const due = sum(reported, (r) => r.dueSoFar);
    const doneOfDue = sum(reported, (r) => r.doneOfDue);
    const late = sum(reported, (r) => r.late);
    const overdue = sum(reported, (r) => r.overdue);
    const clientLate = sum(reported, (r) => r.clientLate);
    const published = sum(reported, (r) => r.published);
    const toPublish = sum(reported, (r) => r.toPublish);
    const tiles = [
      { name: "Tasks done", value: `${done}/${total}`, sub: `${pct(done, total)} of the month` },
      { name: "Due so far", value: `${doneOfDue}/${due}`, sub: due ? `${pct(doneOfDue, due)} done` : "Nothing due yet" },
      { name: "On time", value: pct(done - late, done), sub: late ? `${late} done late` : done ? "None late" : "Nothing done yet" },
      { name: "Overdue now", value: String(overdue), sub: clientLate ? `${clientLate} on clients` : "None on clients", alarm: overdue > 0 },
      { name: "Published", value: `${published}/${toPublish}`, sub: `${pct(published, toPublish)} of the posts` },
    ];
    y = top + blockH + 19;
    const tw = CW / tiles.length;
    const th = 62;
    tiles.forEach((t, i) => {
      const x = M + i * tw;
      this.doc.rect(x + 1, y, tw - 2, th).fill(TILE);
      this.doc.rect(x + 1, y, 2.2, th).fill(t.alarm ? RED : TEAL);
      this.label(t.name, x + 12, y + 11, NAVY, tw - 18);
      this.line(t.value, x + 12, y + 24, { face: "bold", size: 15, color: t.alarm ? RED : NAVY, width: tw - 18 });
      this.line(t.sub, x + 12, y + 45, { size: 7.4, color: GREY, width: tw - 18 });
    });
    this.y = y + th + 26;

    this.glance();
  }

  /** Every client on one table, worst first, like the Reports page. */
  private glance(): void {
    const cols = [
      { head: "Client", w: 150, align: "left" as const },
      { head: "Status", w: 66, align: "left" as const },
      { head: "Done", w: 52, align: "right" as const },
      { head: "Due so far", w: 60, align: "right" as const },
      { head: "Overdue", w: 46, align: "right" as const },
      { head: "Late", w: 36, align: "right" as const },
      { head: "Moved", w: 40, align: "right" as const },
      { head: "Published", w: 53, align: "right" as const },
    ];
    const head = () => {
      this.label("Clients at a glance", M, this.y);
      this.y += 16;
      let x = M;
      for (const c of cols) {
        this.line(c.head.toUpperCase(), x, this.y, { face: "bold", size: 6, color: GREY, spacing: 1.2, width: c.w - 6, align: c.align });
        x += c.w;
      }
      this.y += 12;
      this.rule(this.y, NAVY, 0.8);
      this.y += 6;
    };
    this.ensure(60);
    head();
    for (const row of this.data.rows) {
      if (this.y + 22 > FLOOR) {
        this.newPage();
        head();
      }
      const r = row.report;
      const st = row.hold
        ? { text: "On hold", color: AMBER }
        : r
          ? STATUS[r.status]
          : { text: "No plan", color: GREY };
      const cells = r && !row.hold
        ? [
            `${r.done}/${r.total}`,
            r.dueSoFar ? `${r.doneOfDue}/${r.dueSoFar}` : "–",
            String(r.overdue),
            String(r.late),
            String(r.moved),
            `${r.published}/${r.toPublish}`,
          ]
        : ["", "", "", "", "", ""];
      let x = M;
      this.line(row.name, x, this.y, { face: "semibold", size: 8.6, color: row.hold || !r ? GREY : INK, width: cols[0]!.w - 8 });
      x += cols[0]!.w;
      this.line(st.text, x, this.y, { face: "bold", size: 7.8, color: st.color, width: cols[1]!.w - 6 });
      x += cols[1]!.w;
      cells.forEach((c, i) => {
        const col = cols[i + 2]!;
        const alarm = i === 2 && r && r.overdue > 0;
        this.line(c, x, this.y, { face: alarm ? "bold" : "regular", size: 8.4, color: alarm ? RED : INK, width: col.w - 6, align: "right" });
        x += col.w;
      });
      this.y += 15;
      this.rule(this.y, RULE, 0.5);
      this.y += 5;
    }
    this.y += 10;
    const note =
      "Due so far counts the tasks dated on or before the day above. On time means ticked on or before the task's day " +
      "(its moved day, if it was moved). Overdue counts open tasks past their day; tasks on clients are their approvals and sign-offs.";
    this.ensure(this.height(note, { size: 7.4, lineGap: 2.5 }) + 4);
    this.y += this.text(note, M, this.y, { size: 7.4, color: GREY, lineGap: 2.5 });
  }

  // ── one section a client ─────────────────────────────────────────────────

  clients(): void {
    const reported = this.data.rows.filter((r) => r.report && !r.hold);
    let first = true;
    for (const row of reported) {
      const r = row.report!;
      const light = r.overdueList.length + r.lateList.length + r.movedList.length === 0;
      if (first) {
        this.newPage();
        first = false;
      } else {
        // A client with lists starts on a fresh page; a quiet one follows on if it fits.
        this.ensure(light ? 230 : 400);
        if (this.y > 74) this.y += 22;
      }
      this.client(row, r);
    }
    this.notReported();
  }

  private client(row: ReportRow, r: ClientReport): void {
    const st = STATUS[r.status];
    // Title, with the status on the right.
    const stW = this.width(st.text.toUpperCase(), { face: "bold", size: 7.4, spacing: 1.6 }) + 18;
    this.y += this.text(row.name, M, this.y, { face: "heavy", size: 17, color: NAVY, width: CW - stW - 10, lineGap: 0 });
    const pillY = this.y - 18;
    this.doc.roundedRect(W - M - stW, pillY, stW, 15, 7.5).lineWidth(0.9).stroke(st.color);
    this.line(st.text.toUpperCase(), W - M - stW, pillY + 4.2, { face: "bold", size: 7.4, color: st.color, spacing: 1.6, width: stW, align: "center" });
    this.y += 3;
    const sub = [row.descriptor, row.approved ? "Plan approved" : "Plan not approved yet"].filter(Boolean).join(" · ");
    this.y += this.text(sub, M, this.y, { size: 9, color: GREY });
    this.y += 10;

    // The numbers, in one row of cells.
    const cells = [
      { name: "Done", value: `${r.done}/${r.total}`, sub: pct(r.done, r.total) },
      { name: "Due so far", value: r.dueSoFar ? `${r.doneOfDue}/${r.dueSoFar}` : "–", sub: r.dueSoFar ? pct(r.doneOfDue, r.dueSoFar) : "nothing due" },
      { name: "On time", value: String(r.onTime), sub: r.done ? pct(r.onTime, r.done) : "–" },
      { name: "Late", value: String(r.late), sub: r.late ? `avg ${r.avgLate} d` : "–", alarm: r.late > 0 },
      { name: "Overdue", value: String(r.overdue), sub: r.clientLate ? `${r.clientLate} on client` : "–", alarm: r.overdue > 0 },
      { name: "Moved", value: String(r.moved), sub: "–" },
      { name: "Published", value: `${r.published}/${r.toPublish}`, sub: pct(r.published, r.toPublish) },
    ];
    this.rule(this.y, NAVY, 0.8);
    const cw = CW / cells.length;
    const y0 = this.y + 9;
    cells.forEach((c, i) => {
      const x = M + i * cw;
      this.label(c.name, x, y0, GREY, cw - 6);
      this.line(c.value, x, y0 + 12, { face: "bold", size: 13, color: c.alarm ? RED : NAVY, width: cw - 6 });
      this.line(c.sub, x, y0 + 30, { size: 7.2, color: GREY, width: cw - 6 });
    });
    this.y = y0 + 44;
    this.rule(this.y, RULE, 0.7);
    this.y += 16;

    this.channels(r);
    this.list("Overdue", RED, r.overdueList, (t) =>
      `due ${short(t.due)} · ${plural(t.days, "day")} overdue`,
    );
    this.list("Done late", AMBER, r.lateList, (t) =>
      `due ${short(t.due)}, done ${t.doneOn ? short(t.doneOn) : ""} · ${plural(t.days, "day")} late`,
    );
    this.list("Moved", NAVY, r.movedList, (t) =>
      `${short(t.planned)} → ${short(t.due)} · ${t.moved > 0 ? "+" : "−"}${plural(Math.abs(t.moved), "day")}`,
    );
    if (r.overdueList.length + r.lateList.length + r.movedList.length === 0) {
      this.ensure(20);
      this.y += this.text(
        r.dueSoFar ? "Nothing overdue, late or moved." : "Nothing is due yet, so there is nothing to report on.",
        M,
        this.y,
        { face: "italic", size: 8.6, color: GREY },
      );
    }
  }

  /** Done against total for each channel, as bars. */
  private channels(r: ClientReport): void {
    if (!r.channels.length) return;
    this.ensure(30 + r.channels.length * 17);
    this.label("By channel", M, this.y);
    this.y += 15;
    const nameW = 150;
    const valueW = 120;
    const barX = M + nameW;
    const barW = CW - nameW - valueW - 12;
    for (const c of r.channels) {
      this.line(c.channel, M, this.y, { face: "semibold", size: 8.4, color: INK, width: nameW - 10 });
      const by = this.y + 3.2;
      this.doc.roundedRect(barX, by, barW, 5, 2.5).fill(RULE);
      const doneW = c.total ? (barW * c.done) / c.total : 0;
      if (doneW > 0) this.doc.roundedRect(barX, by, Math.max(doneW, 5), 5, 2.5).fill(TEAL);
      const overW = c.total ? (barW * c.overdue) / c.total : 0;
      if (overW > 0) this.doc.rect(barX + doneW, by, overW, 5).fill(RED);
      const v = `${c.done}/${c.total} done${c.overdue ? ` · ${c.overdue} overdue` : ""}`;
      this.line(v, W - M - valueW, this.y, { size: 8, color: c.overdue ? RED : GREY, width: valueW, align: "right" });
      this.y += 17;
    }
    this.y += 12;
  }

  /** Tasks under a coloured heading: the step, its piece and channel, then the dates. */
  private list(title: string, color: string, tasks: TaskLine[], when: (t: TaskLine) => string): void {
    if (!tasks.length) return;
    const shown = tasks.slice(0, LIST_MAX);
    const rightW = 170;
    const leftW = CW - rightW - 14;
    const rowH = (t: TaskLine) =>
      Math.max(this.height(t.step, { face: "semibold", size: 8.6, width: leftW }), 11) + 19;
    this.ensure(22 + rowH(shown[0]!));
    this.doc.rect(M, this.y + 0.5, 2.2, 8).fill(color);
    this.label(`${title} · ${tasks.length}`, M + 9, this.y + 1, color, CW);
    this.y += 16;
    for (const t of shown) {
      const h = rowH(t);
      this.ensure(h);
      const stepH = this.text(t.step, M, this.y, { face: "semibold", size: 8.6, color: INK, width: leftW });
      const meta = [t.piece, t.channel].filter(Boolean).join(" · ");
      this.line(meta, M, this.y + stepH + 1, { size: 7.4, color: GREY, width: leftW });
      this.line(when(t), W - M - rightW, this.y, { face: "semibold", size: 8, color, width: rightW, align: "right" });
      if (t.client) {
        this.line("Waiting on client", W - M - rightW, this.y + 12, { size: 7.2, color: AMBER, width: rightW, align: "right" });
      }
      this.y += h;
      this.rule(this.y - 4.5, RULE, 0.5);
    }
    if (tasks.length > shown.length) {
      this.ensure(16);
      this.y += this.text(`+ ${tasks.length - shown.length} more in the to-do`, M, this.y, { face: "italic", size: 8, color: GREY });
    }
    this.y += 12;
  }

  /** Held clients and clients without a plan, so nobody is missing without a reason. */
  private notReported(): void {
    const rows = this.data.rows.filter((r) => r.hold || !r.report);
    if (!rows.length) return;
    this.ensure(50 + rows.length * 26);
    this.y += 14;
    this.y += this.text("Not in this report", M, this.y, { face: "heavy", size: 17, color: NAVY, lineGap: 0 });
    this.y += 3;
    this.y += this.text("Clients on hold, and clients with no plan for this month.", M, this.y, { size: 9, color: GREY });
    this.y += 10;
    this.rule(this.y, NAVY, 0.8);
    this.y += 8;
    for (const r of rows) {
      this.ensure(26);
      this.line(r.name, M, this.y, { face: "semibold", size: 8.8, color: INK, width: 200 });
      const why = r.hold
        ? `On hold since ${short(r.hold.since)}${r.hold.reason ? ` · ${r.hold.reason}` : ""}`
        : `No plan for ${monthName(this.data.month)}`;
      this.line(why, M + 210, this.y, { size: 8.4, color: r.hold ? AMBER : GREY, width: CW - 210 });
      this.y += 16;
      this.rule(this.y, RULE, 0.5);
      this.y += 6;
    }
  }

  footers(): void {
    const range = this.doc.bufferedPageRange();
    for (let i = 0; i < range.count; i += 1) {
      this.doc.switchToPage(range.start + i);
      this.text(
        `Prepared by ${this.agency.preparedBy} · Internal, not for clients · Page ${i + 1} of ${range.count}`,
        M,
        H - 33,
        { size: 6.6, color: GREY, align: "right" },
      );
    }
  }
}

export async function renderReport(data: ReportData, agency?: Agency): Promise<Buffer> {
  const w = new ReportWriter(data, agency ?? (await loadAgency()));
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    w.doc.on("data", (c: Buffer) => chunks.push(c));
    w.doc.on("end", () => resolve(Buffer.concat(chunks)));
    w.doc.on("error", reject);
  });
  w.cover();
  w.clients();
  w.footers();
  w.doc.end();
  return done;
}
