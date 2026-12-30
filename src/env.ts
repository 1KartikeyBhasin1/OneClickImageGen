import { z } from "zod";

/**
 * Database and storage settings, read and checked once.
 *
 * Lazy on purpose: a module that imports this does not fail at import time, so
 * a CLI script that never touches S3 does not need AWS keys. The first caller
 * that needs a value gets a clear error naming every missing one.
 */

const Schema = z.object({
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  DB_SCHEMA: z
    .string()
    .regex(/^[a-z_][a-z0-9_]*$/, "DB_SCHEMA must be a plain lowercase identifier")
    .default("content_planner"),
  // The server is shared and holds 50 connections for every product: ask for few.
  DB_POOL_MAX: z.coerce.number().int().positive().default(4),
  STORAGE_DRIVER: z.enum(["s3", "local"]).default("s3"),
  AWS_ACCESS_KEY_ID: z.string().optional(),
  AWS_SECRET_ACCESS_KEY: z.string().optional(),
  AWS_REGION: z.string().default("ap-south-1"),
  AWS_S3_BUCKET_NAME: z.string().optional(),
  S3_URL_TTL_SECONDS: z.coerce.number().int().min(30).max(3600).default(300),
});

export type Env = z.output<typeof Schema>;

let cached: Env | undefined;

export function env(): Env {
  if (cached) return cached;
  const parsed = Schema.safeParse(process.env);
  if (!parsed.success) {
    throw new Error(`Invalid environment:\n${z.prettifyError(parsed.error)}`);
  }
  const e = parsed.data;
  if (e.STORAGE_DRIVER === "s3") {
    const missing = (
      ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_S3_BUCKET_NAME"] as const
    ).filter((k) => !e[k]);
    if (missing.length > 0) {
      throw new Error(
        `STORAGE_DRIVER=s3 needs ${missing.join(", ")} in .env (or set STORAGE_DRIVER=local).`,
      );
    }
  }
  cached = e;
  return e;
}
