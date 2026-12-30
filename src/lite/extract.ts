import { readFile } from "node:fs/promises";
import path from "node:path";
import { blobStore } from "../storage/blob.ts";
import { DOCUMENTS_PREFIX } from "../storage/keys.ts";

/**
 * Pull plain text out of a source document.
 *
 * The full pipeline sends the PDF to Claude as a native document block, which
 * reads layout, swatches and logo lockups as images — better, and an order of
 * magnitude dearer, because a deck is tens of thousands of input tokens every
 * time it is sent. The lite path trades that away: a text layer is a few
 * thousand tokens and costs cents.
 *
 * What you lose is real, so it is worth naming: colours only shown and never
 * written down, type specimens, and anything that lives in an image. If a
 * brand's palette is a row of unlabelled swatches, the lite path cannot see it
 * and the brief will say so rather than invent one.
 */

/** pdfjs is already here as a dependency of pdf-to-img, so this adds no install. */
async function fromPdf(bytes: Buffer): Promise<string> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  // `destroy` lives on the loading task, not the document, so keep the task.
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    // Without this pdfjs warns once per page on stderr about standard fonts.
    // Silent: pdfjs otherwise warns once per page that it cannot load its
    // standard fonts, which it cannot — Node's fetch won't read file:// URLs.
    // Irrelevant here either way, since this reads the text layer, not glyphs.
    verbosity: 0,
  });
  const doc = await task.promise;

  const pages: string[] = [];
  for (let n = 1; n <= doc.numPages; n += 1) {
    const content = await (await doc.getPage(n)).getTextContent();
    const text = content.items
      .map((i) => ("str" in i ? i.str : ""))
      .join(" ")
      .replace(/\s+/g, " ")
      // Letter-spaced display type ("W H A T") extracts as separate glyphs.
      // Rejoin runs of 3+ single characters so the model reads words, not noise.
      .replace(/(?:[A-Za-z] ){2,}[A-Za-z]/g, (run) => run.replace(/ /g, ""))
      .trim();
    if (text) pages.push(`[page ${n}]\n${text}`);
  }
  await task.destroy();
  return pages.join("\n\n");
}

/**
 * The document's bytes. A `documents/...` key (what `Document.file` now holds)
 * is read through the blob store; anything else is taken as a local path, so
 * the CLI can still point at a file on disk.
 */
async function readSource(file: string): Promise<Buffer> {
  const key = file.replace(/\\/g, "/");
  if (key.startsWith(DOCUMENTS_PREFIX)) {
    const data = await (await blobStore()).get(key);
    if (data) return data;
    throw new Error(`no document stored at ${key}.`);
  }
  return readFile(file);
}

/**
 * `file` is a blob key (`documents/pradhan.pdf`) or a local path; pass a Buffer
 * as `data` to skip the read entirely (the name then only picks the reader).
 */
export async function extractText(
  file: string,
  data?: Buffer,
): Promise<{ text: string; kind: string }> {
  const ext = path.extname(file).toLowerCase();

  if (ext === ".pdf")
    return { text: await fromPdf(data ?? (await readSource(file))), kind: "pdf text layer" };
  if ([".txt", ".md", ".markdown"].includes(ext)) {
    return { text: (data ?? (await readSource(file))).toString("utf8"), kind: "plain text" };
  }
  if (ext === ".docx") {
    throw new Error(
      "A .docx needs a reader this project doesn't have. Save it as .txt " +
        "(Word: File > Save As > Plain Text) and pass that — same result, no dependency.",
    );
  }
  throw new Error(
    `Don't know how to read ${ext || "a file with no extension"}. Use .pdf, .txt or .md.`,
  );
}
