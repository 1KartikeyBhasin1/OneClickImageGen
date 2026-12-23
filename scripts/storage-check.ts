/**
 * Connects to Postgres and the blob store and round-trips one row and one
 * object. Run: npm run storage-check
 */
import { pool, query } from "../src/db/client.ts";
import { env } from "../src/env.ts";
import { blobStore } from "../src/storage/blob.ts";

const e = env();
console.log(`schema=${e.DB_SCHEMA} driver=${e.STORAGE_DRIVER}`);

const r = await query<{ n: string }>(
  `SELECT count(*) AS n FROM information_schema.tables WHERE table_schema = $1`,
  [e.DB_SCHEMA],
);
console.log(`db ok: ${r.rows[0]?.n} tables in ${e.DB_SCHEMA}`);

const store = await blobStore();
const key = `runs/00000000-000000-storage-check/probe.txt`;
const body = `probe ${new Date().toISOString()}`;
await store.put(key, body);
const back = await store.getText(key);
if (back !== body) throw new Error(`blob round-trip mismatch: got ${back}`);
const url = await store.presignGet(key);
if (url) {
  const res = await fetch(url);
  if ((await res.text()) !== body) throw new Error("presigned GET returned wrong body");
  console.log("presigned GET ok");
}
await store.delete(key);
console.log(`blob ok (${store.kind})`);
await pool().end();
