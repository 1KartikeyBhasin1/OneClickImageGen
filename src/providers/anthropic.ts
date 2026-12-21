import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { z } from "zod";
import { CLAUDE_PRICING, MODELS } from "../config.ts";

/**
 * Claude adapter. Every stage that thinks goes through here.
 *
 * Three things this centralises:
 *   - structured output via zod, so a stage's contract is its schema
 *   - prompt caching of the brand brief, which every stage after S2 resends
 *   - refusal / truncation handling, which otherwise fails silently-ish
 */

export const anthropic = new Anthropic();

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

/** A system block. `cache: true` marks a cache breakpoint — put it on the big, stable stuff. */
export type SystemBlock = { text: string; cache?: boolean };

export type Usage = {
  inputTokens: number;
  outputTokens: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
  costUsd: number;
};

/** A PDF as a native document block. Claude reads layout and imagery directly — no OCR step. */
export function pdfBlock(pdf: Buffer): Anthropic.ContentBlockParam {
  return {
    type: "document",
    source: {
      type: "base64",
      media_type: "application/pdf",
      data: pdf.toString("base64"),
    },
  };
}

export function imageBlock(
  png: Buffer,
  mediaType: "image/png" | "image/jpeg" = "image/png",
): Anthropic.ContentBlockParam {
  return {
    type: "image",
    source: {
      type: "base64",
      media_type: mediaType,
      data: png.toString("base64"),
    },
  };
}

/**
 * A text block in the user turn.
 *
 * `cache: true` marks a cache breakpoint: the request up to and including this
 * block is stored, and a later request that starts with the same bytes reads it
 * at a tenth of the price instead of being charged again. Put it after the
 * material that does not change between calls.
 */
export function textBlock(text: string, opts?: { cache?: boolean }): Anthropic.ContentBlockParam {
  return {
    type: "text",
    text,
    ...(opts?.cache ? { cache_control: { type: "ephemeral" as const } } : {}),
  };
}

function toSystem(blocks: SystemBlock[]): Anthropic.TextBlockParam[] {
  return blocks.map((b) => ({
    type: "text" as const,
    text: b.text,
    ...(b.cache ? { cache_control: { type: "ephemeral" as const } } : {}),
  }));
}

function accountFor(model: string, usage: Anthropic.Usage): Usage {
  const price = CLAUDE_PRICING[model] ?? CLAUDE_PRICING["claude-opus-5-5"]!;
  const inputTokens = usage.input_tokens;
  const outputTokens = usage.output_tokens;
  const cacheWriteTokens = usage.cache_creation_input_tokens ?? 0;
  const cacheReadTokens = usage.cache_read_input_tokens ?? 0;

  const costUsd =
    (inputTokens * price.in +
      outputTokens * price.out +
      cacheWriteTokens * price.in * 1.25 +
      cacheReadTokens * price.cacheRead) /
    1_000_000;

  return {
    inputTokens,
    outputTokens,
    cacheWriteTokens,
    cacheReadTokens,
    costUsd,
  };
}

export class ClaudeStageError extends Error {
  /** What the failed call still cost, when it got far enough to be billed. */
  usage?: Usage;
  constructor(message: string, usage?: Usage) {
    super(message);
    this.usage = usage;
  }
}

/**
 * How many times a refusal is retried before giving up.
 *
 * Refusal classification is probabilistic. Measured on this project: two
 * consecutive S4 runs came back `refusal / reasoning_extraction` — a category
 * about reverse-engineering model outputs — and the identical request then
 * succeeded on the next attempt. The work being asked for is a marketing
 * campaign, so that is a false positive, and treating it as fatal means a
 * pipeline that randomly loses a paid run.
 *
 * It is a small, loud, bounded retry on purpose. A refusal that survives three
 * attempts is treated as real and raised, and every retry prints, so this can
 * never quietly grind against a model that is correctly declining something.
 */
const REFUSAL_RETRIES = 2;
const NETWORK_RETRIES = 3;

/**
 * Is this a dropped connection rather than a rejected request?
 *
 * The SDK retries its own HTTP failures, but not a stream that dies after the
 * response has started: that surfaces as `AnthropicError: terminated` wrapping
 * an ECONNRESET, and it killed a run at S7 with S4 and S5 already paid for.
 * These long thinking calls hold a TLS connection open for minutes, so the
 * tail risk is real and it is worth absorbing rather than failing the stage.
 *
 * Deliberately narrow: only transport-layer symptoms. A 4xx the server
 * actually meant — a refusal, a bad schema, no credit — must still fail fast
 * rather than be retried three times at full price.
 */
function isTransportFailure(err: unknown): boolean {
  const seen = new Set<unknown>();
  for (
    let e: unknown = err;
    e != null && !seen.has(e);
    e = (e as { cause?: unknown }).cause
  ) {
    seen.add(e);
    const code = (e as { code?: unknown }).code;
    if (
      typeof code === "string" &&
      [
        "ECONNRESET",
        "ECONNREFUSED",
        "ETIMEDOUT",
        "EPIPE",
        "ENOTFOUND",
        "EAI_AGAIN",
        "UND_ERR_SOCKET",
      ].includes(code)
    )
      return true;
    const message = (e as { message?: unknown }).message;
    if (
      typeof message === "string" &&
      /terminated|socket hang up|network|fetch failed|aborted/i.test(message)
    )
      return true;
  }
  return false;
}

/** Retry a dropped connection. Separate from the refusal retry: different cause, different backoff. */
async function withNetworkRetry<T>(
  label: string,
  send: () => Promise<T>,
): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await send();
    } catch (err) {
      if (attempt >= NETWORK_RETRIES || !isTransportFailure(err)) throw err;
      const wait = 3_000 * 2 ** attempt;
      console.warn(
        `  ! ${label} lost its connection (attempt ${attempt + 1}/${NETWORK_RETRIES + 1}) — ` +
          `retrying in ${wait / 1000}s.`,
      );
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

function refusalMessage(response: {
  stop_details?: {
    category?: string | null;
    explanation?: string | null;
  } | null;
}): string {
  const d = response.stop_details;
  return `Claude declined the request (${d?.category ?? "unknown"}): ${d?.explanation ?? ""}`;
}

/** Retry wrapper for the refusal classifier's false positives. */
async function withRefusalRetry<T extends { stop_reason: string | null }>(
  label: string,
  send: () => Promise<T>,
): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    const response = await send();
    if (response.stop_reason !== "refusal" || attempt >= REFUSAL_RETRIES)
      return response;
    console.warn(
      `  ! ${label} was refused (attempt ${attempt + 1}/${REFUSAL_RETRIES + 1}) — retrying.`,
    );
    await new Promise((r) => setTimeout(r, 2_000 * (attempt + 1)));
  }
}

/**
 * One structured call. The schema *is* the stage contract: if Claude can't fill
 * it, the stage fails loudly here rather than handing malformed data downstream.
 */
export async function structured<S extends z.ZodType>(opts: {
  schema: S;
  system: SystemBlock[];
  content: string | Anthropic.ContentBlockParam[];
  model?: string;
  effort?: Effort;
  /** Includes thinking tokens. Raise it for ideation; the SDK scales its timeout to match. */
  maxTokens?: number;
}): Promise<{ data: z.output<S>; usage: Usage }> {
  const model = opts.model ?? MODELS.thinking;
  const limit = opts.maxTokens ?? 16_000;

  // The SDK parses the JSON inside finalMessage(), so a reply cut off at
  // max_tokens throws "Unexpected end of JSON input" before stop_reason can be
  // read. Keep the last snapshot of the stream to say why, and what it cost.
  let last: { stop_reason: string | null; usage: Anthropic.Usage } | undefined;

  // Streamed, not `messages.parse`. The SDK refuses a non-streaming request
  // whose max_tokens implies more than ~10 minutes of generation, which every
  // thinking stage here does. `finalMessage()` still gives us `parsed_output`.
  let response;
  try {
    response = await withRefusalRetry(model, () =>
      withNetworkRetry(model, () => {
        last = undefined;
        return anthropic.messages
          .stream({
            model,
            max_tokens: limit,
            system: toSystem(opts.system),
            messages: [{ role: "user", content: opts.content }],
            output_config: {
              effort: opts.effort ?? "high",
              format: zodOutputFormat(opts.schema),
            },
          })
          .on("streamEvent", (_event, snapshot) => {
            last = { stop_reason: snapshot.stop_reason, usage: snapshot.usage };
          })
          .finalMessage();
      }),
    );
  } catch (err) {
    if (!(err instanceof Anthropic.AnthropicError) || err instanceof Anthropic.APIError || !last) throw err;
    const usage = accountFor(model, last.usage);
    if (last.stop_reason === "max_tokens") {
      throw new ClaudeStageError(
        `The answer ran past the ${limit.toLocaleString("en")}-token limit and was cut off before it was complete.`,
        usage,
      );
    }
    throw new ClaudeStageError(
      `The answer did not match the plan format (${last.stop_reason ?? "no stop reason"}): ${err.message}`,
      usage,
    );
  }

  if (response.stop_reason === "refusal") {
    throw new ClaudeStageError(
      `${refusalMessage(response)} (still refused after ${REFUSAL_RETRIES + 1} attempts)`,
    );
  }
  if (response.stop_reason === "max_tokens") {
    throw new ClaudeStageError(
      `Output hit max_tokens (${limit}) before the schema was complete. Raise maxTokens for this stage.`,
      accountFor(model, response.usage),
    );
  }
  if (response.parsed_output == null) {
    throw new ClaudeStageError(
      "Structured output failed to parse against the schema.",
    );
  }

  return {
    data: response.parsed_output as z.output<S>,
    usage: accountFor(model, response.usage),
  };
}

/** Free-form prose — for the human-readable reel script, not for data. */
export async function prose(opts: {
  system: SystemBlock[];
  content: string | Anthropic.ContentBlockParam[];
  model?: string;
  effort?: Effort;
  maxTokens?: number;
}): Promise<{ text: string; usage: Usage }> {
  const model = opts.model ?? MODELS.thinking;

  const response = await withRefusalRetry(model, () =>
    withNetworkRetry(model, () =>
      anthropic.messages
        .stream({
          model,
          max_tokens: opts.maxTokens ?? 16_000,
          system: toSystem(opts.system),
          messages: [{ role: "user", content: opts.content }],
          output_config: { effort: opts.effort ?? "medium" },
        })
        .finalMessage(),
    ),
  );

  if (response.stop_reason === "refusal") {
    throw new ClaudeStageError(
      `${refusalMessage(response)} (still refused after ${REFUSAL_RETRIES + 1} attempts)`,
    );
  }

  const text = response.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n");

  return { text, usage: accountFor(model, response.usage) };
}
