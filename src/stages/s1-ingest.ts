import { readFile } from "node:fs/promises";
import path from "node:path";
import { saveBinary } from "../run/store.ts";

/**
 * S1 — ingest.
 *
 * Deliberately thin. There is no PDF parsing library here and there shouldn't
 * be: Claude reads the PDF natively as a document block, including the layout
 * and the imagery, which is exactly what a brand deck needs. Pulling text out
 * with a parser would throw away the half of the deck that matters.
 *
 * All this stage does is validate against the API's limits and park a copy of
 * the source in the run folder so the run is self-contained and reproducible.
 */

/** Hard limits on a `document` block. Exceeding either is a 400, not a degradation. */
export const PDF_MAX_BYTES = 32 * 1024 * 1024;
export const PDF_MAX_PAGES = 100;

export type Ingested = {
  pdf: Buffer;
  filename: string;
  bytes: number;
  /** Advisory only — see estimatePageCount. */
  estimatedPages: number | null;
};

/**
 * Counts page objects in the raw bytes. Returns null when the PDF stores its
 * page tree in compressed object streams, which most modern exporters do — so a
 * null here means "unknown", never "zero". Advisory because the real check is
 * the API's, and we'd rather not add a parser dependency for a warning.
 */
export function estimatePageCount(pdf: Buffer): number | null {
  const head = pdf.toString("latin1");
  const fromCount = /\/Count\s+(\d+)/.exec(head);
  const typePages = head.match(/\/Type\s*\/Page(?![s/\w])/g)?.length ?? 0;

  if (typePages > 0) return typePages;
  if (fromCount?.[1]) return Number(fromCount[1]);
  return null;
}

export async function ingestPdf(opts: { runId: string; pdfPath: string }): Promise<Ingested> {
  const pdf = await readFile(opts.pdfPath);
  const filename = path.basename(opts.pdfPath);

  if (pdf.subarray(0, 5).toString("latin1") !== "%PDF-") {
    throw new Error(`${filename} is not a PDF (missing %PDF- header).`);
  }
  if (pdf.byteLength > PDF_MAX_BYTES) {
    throw new Error(
      `${filename} is ${(pdf.byteLength / 1024 / 1024).toFixed(1)}MB; the limit is 32MB. ` +
        `Export it at a lower image quality, or split it and ingest the brand section.`,
    );
  }

  const estimatedPages = estimatePageCount(pdf);
  if (estimatedPages !== null && estimatedPages > PDF_MAX_PAGES) {
    throw new Error(
      `${filename} looks like ${estimatedPages} pages; the limit is ${PDF_MAX_PAGES}. ` +
        `Split it and ingest the brand + campaign sections.`,
    );
  }

  await saveBinary(opts.runId, "source.pdf", pdf);

  return { pdf, filename, bytes: pdf.byteLength, estimatedPages };
}
