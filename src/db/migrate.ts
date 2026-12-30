import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { env } from "../env.ts";
import { pool } from "./client.ts";

/**
 * Apply db/migrations/*.sql in name order, once each, inside DB_SCHEMA.
 *
 * Creates the schema if it is missing and records applied files in
 * schema_migrations. An advisory lock keeps two starting servers from racing.
 */
export async function migrate(log: (s: string) => void = () => {}): Promise<string[]> {
  const schema = env().DB_SCHEMA;
  const dir = path.join(process.cwd(), "db", "migrations");
  const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();

  const client = await pool().connect();
  const applied: string[] = [];
  try {
    await client.query("SELECT pg_advisory_lock(hashtext('ocg-migrate'))");
    await client.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
    await client.query(`SET search_path TO "${schema}"`);
    await client.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         name text PRIMARY KEY,
         applied_at timestamptz NOT NULL DEFAULT now()
       )`,
    );
    const done = new Set(
      (await client.query<{ name: string }>("SELECT name FROM schema_migrations")).rows.map(
        (r) => r.name,
      ),
    );
    for (const f of files) {
      if (done.has(f)) continue;
      const sql = await readFile(path.join(dir, f), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [f]);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw new Error(`migration ${f} failed: ${(err as Error).message}`);
      }
      applied.push(f);
      log(`applied ${f}`);
    }
  } finally {
    await client.query("SELECT pg_advisory_unlock(hashtext('ocg-migrate'))").catch(() => {});
    client.release();
  }
  return applied;
}
