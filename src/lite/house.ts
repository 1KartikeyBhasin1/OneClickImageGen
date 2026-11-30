import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

/**
 * The house creative doctrine lives on disk, not in a TypeScript file.
 *
 * It is taste, and taste is the thing that changes. "Every frame looks the
 * same", "make it explain itself", "that came out bland" are all edits to a
 * brief, and none of them should be edits to a program. Holding them in
 * `house/` means whoever has opinions about the work can change the work
 * without touching source, and means onboarding a client is a document plus a
 * folder rather than a patch.
 *
 * Three layers, and they are deliberately separate:
 *
 *   house/art-direction.md     how this shop makes anything, for every client
 *   house/modes/<name>.md      the register a run is made in
 *   decks/<stem>.brief.md      one client's standing direction
 *
 * Nothing client-specific belongs in the first two. If it mentions a brand by
 * name, it is in the wrong file.
 */
const HOUSE = process.env.HOUSE_DIR ?? "house";

/** The craft doctrine: composition, typography, what makes a frame an idea. */
export async function artDirection(): Promise<string> {
  const p = path.join(HOUSE, "art-direction.md");
  try {
    return (await readFile(p, "utf8")).trim();
  } catch {
    throw new Error(
      `missing ${p}. The house art direction lives there, not in the source.`,
    );
  }
}

/**
 * Every register in `house/modes/`. Adding one is adding a file: no code
 * change, no enum to extend, and it shows up in the picker on the next run.
 */
export async function loadModes(): Promise<Record<string, string>> {
  const dir = path.join(HOUSE, "modes");
  let files: string[];
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith(".md")).sort();
  } catch {
    throw new Error(`missing ${dir}. Each register is one .md file in there.`);
  }
  const out: Record<string, string> = {};
  for (const f of files) {
    const body = (await readFile(path.join(dir, f), "utf8")).trim();
    if (body) out[path.basename(f, ".md")] = body;
  }
  if (Object.keys(out).length === 0) throw new Error(`no registers in ${dir}`);
  return out;
}

/**
 * How a register describes itself, in one line: the opening sentence of its own
 * file. A new register in `house/modes/` turns up in the terminal picker and in
 * the UI with its own words, and there is no second list of descriptions
 * anywhere in the source to fall out of step with it.
 */
export function blurb(body: string): string {
  const head = body.replace(/^[*]{2}Register:[^*]*[*]{2}\s*/, "");
  const first = head.split(/\r?\n/)[0] ?? "";
  const sentence = first.split(/(?<=[.])\s/)[0] ?? first;
  return sentence.length > 110 ? sentence.slice(0, 107).trimEnd() + "…" : sentence;
}

export type Register = { name: string; blurb: string };

/** Every register, ready to put in front of somebody choosing one. */
export async function loadRegisters(): Promise<Register[]> {
  const modes = await loadModes();
  return Object.entries(modes).map(([name, body]) => ({
    name,
    blurb: blurb(body),
  }));
}
