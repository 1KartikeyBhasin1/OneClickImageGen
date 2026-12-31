import pg from "pg";
import { env } from "../env.ts";

/**
 * One Postgres pool per process.
 *
 * Every connection is pinned to DB_SCHEMA through search_path, so queries use
 * bare table names and can never land in another app's schema on the shared
 * database. Kept on globalThis so Next's dev reloads do not open a new pool on
 * every edit.
 */

type Holder = { __ocgPool?: pg.Pool };
const g = globalThis as Holder;

// numeric (cost_usd) comes back as a string by default; the ledger wants numbers.
pg.types.setTypeParser(1700, (v) => Number(v));

export function pool(): pg.Pool {
  if (g.__ocgPool) return g.__ocgPool;
  const e = env();
  const p = new pg.Pool({
    connectionString: e.DATABASE_URL,
    max: e.DB_POOL_MAX,
    // Sent in the startup packet, so it applies before the first query.
    options: `-c search_path=${e.DB_SCHEMA}`,
  });
  p.on("error", (err) => {
    console.error("[db] idle client error:", err.message);
  });
  g.__ocgPool = p;
  return p;
}

/**
 * The database server is shared by every Prometrix product and caps how many
 * connections it takes (50). When it is full, Postgres refuses a new one with
 * "sorry, too many clients already" (53300), or "the database system is
 * starting up / shutting down" (57P03) during a restart. Both pass in seconds,
 * so the first connection is retried a few times before the error reaches the
 * page. Errors from a query that did run are never retried.
 */
const BUSY = new Set(["53300", "57P03"]);
const WAITS = [250, 600, 1200, 2500];

function isBusy(err: unknown): boolean {
  return BUSY.has((err as { code?: string } | null)?.code ?? "");
}

async function withRoom<T>(fn: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (!isBusy(err) || i >= WAITS.length) throw err;
      console.warn(`[db] server full, retrying in ${WAITS[i]} ms`);
      await new Promise((r) => setTimeout(r, WAITS[i]));
    }
  }
}

export async function query<R extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<pg.QueryResult<R>> {
  return withRoom(() => pool().query<R>(text, params));
}

/** Run fn inside BEGIN/COMMIT on one client; ROLLBACK on throw. */
export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await withRoom(() => pool().connect());
  try {
    await client.query("BEGIN");
    const out = await fn(client);
    await client.query("COMMIT");
    return out;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
