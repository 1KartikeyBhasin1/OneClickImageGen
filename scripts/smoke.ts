/**
 * P0 proof: the two things everything else is built on.
 *   1. a structured Claude call that comes back schema-valid
 *   2. one image render that lands on disk at the right pixel size
 *
 * Run: npm run smoke          (needs ANTHROPIC_API_KEY + OPENAI_API_KEY in .env.local)
 *      npm run smoke -- claude    only the Claude leg (free-ish, ~$0.01)
 *      npm run smoke -- image     only the image leg (~$0.04)
 */

import { mkdir, writeFile } from "node:fs/promises";
import { z } from "zod";
import { MODELS } from "../src/config.ts";
import { structured } from "../src/providers/anthropic.ts";
import { renderImage } from "../src/providers/openai-image.ts";

const only = process.argv[2];
const OUT = "runs/_smoke";

function requireKey(name: string): void {
  if (!process.env[name]) {
    console.error(`✗ ${name} is not set. Copy .env.example to .env.local and fill it in.`);
    process.exit(1);
  }
}

async function claudeLeg(): Promise<void> {
  requireKey("ANTHROPIC_API_KEY");

  const Schema = z.object({
    bigIdea: z.string(),
    pillars: z.array(z.object({ name: z.string(), angle: z.string() })),
    taglineOptions: z.array(z.string()),
  });

  const t0 = Date.now();
  const { data, usage } = await structured({
    schema: Schema,
    model: MODELS.thinking,
    effort: "low",
    maxTokens: 4000,
    system: [
      {
        text: "You are a creative director. Answer only through the provided schema.",
        cache: true,
      },
    ],
    content:
      "Invent a small campaign concept for a fictional refillable-cleaning brand: one big idea, two pillars, three tagline options.",
  });

  console.log(`✓ ${MODELS.thinking} — structured output parsed in ${Date.now() - t0}ms`);
  console.log(`  big idea: ${data.bigIdea}`);
  console.log(`  pillars:  ${data.pillars.map((p) => p.name).join(", ")}`);
  console.log(
    `  tokens:   in ${usage.inputTokens} / out ${usage.outputTokens} / cache-write ${usage.cacheWriteTokens} / cache-read ${usage.cacheReadTokens}`,
  );
  console.log(`  cost:     $${usage.costUsd.toFixed(4)}`);
}

async function imageLeg(): Promise<void> {
  requireKey("OPENAI_API_KEY");

  const t0 = Date.now();
  const result = await renderImage({
    prompt:
      "Editorial product still life: a matte refillable spray bottle on a sunlit concrete ledge, " +
      "single hard light source from the upper left, long soft shadow, muted sage and bone palette, " +
      "shallow depth of field, 85mm, no text anywhere in the image.",
    aspect: "4:5",
    model: MODELS.imageVolume,
    complexity: "low",
  });

  await mkdir(OUT, { recursive: true });
  const path = `${OUT}/smoke-4x5.png`;
  await writeFile(path, result.png);

  console.log(`✓ ${result.model} — rendered + cropped in ${Date.now() - t0}ms`);
  console.log(`  file:   ${path} (${(result.png.length / 1024).toFixed(0)} KB, expect 1024x1280)`);
  console.log(`  tokens: in ${result.tokens.input} / out ${result.tokens.output}`);
  console.log(`  cost:   $${result.costUsd.toFixed(4)}`);
}

const legs: Record<string, () => Promise<void>> = { claude: claudeLeg, image: imageLeg };

if (only && !legs[only]) {
  console.error(`Unknown leg "${only}". Use: claude | image | (nothing for both)`);
  process.exit(1);
}

for (const [name, run] of Object.entries(legs)) {
  if (only && only !== name) continue;
  try {
    await run();
  } catch (error) {
    console.error(`✗ ${name} leg failed:`, error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
