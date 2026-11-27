import { readFile, writeFile } from "node:fs/promises";
import { composeCopy, loadBrandFonts, themeFor } from "../src/compose/typeset.ts";
import { BrandBrief } from "../src/schemas/brand.ts";

/** Free check of the typesetting layer: composes copy over an existing render. */
const brief = BrandBrief.parse(JSON.parse(await readFile("runs/_fixture/brand-brief.json", "utf8")));
const families = loadBrandFonts();
const theme = themeFor(brief, families);
console.log(`fonts registered: ${families.length}`);
console.log(theme);

const image = await readFile("runs/_smoke/smoke-4x5.png");
const out = await composeCopy({
  image,
  theme,
  overlay: {
    headline: "Your commute is not a workout",
    subhead: "Merino base layers that arrive dry, not heroic.",
    cta: "Shop the base layer",
  },
});
await writeFile("runs/_smoke/composed-4x5.png", out);
console.log(`wrote runs/_smoke/composed-4x5.png (${out.length} bytes)`);
