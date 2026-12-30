import { copyFile, mkdir, readdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { BRAND_DIR, DECKS_DIR, RUNS_DIR } from "../config.ts";
import type { BlobInfo, BlobStore, PutOptions } from "./blob.ts";

/**
 * The old folders, behind the blob interface. keys.ts guarantees every key
 * starts with one of the roots below and has no ".." segment.
 */
const ROOTS: Array<[string, string]> = [
  ["runs/", RUNS_DIR],
  ["documents/", DECKS_DIR],
  ["brands/", BRAND_DIR],
  ["plans/", process.env.PLANS_DIR ?? "plans"],
];

function toPath(key: string): string {
  for (const [prefix, dir] of ROOTS) {
    if (key.startsWith(prefix)) return path.join(dir, key.slice(prefix.length));
  }
  throw new Error(`key outside known roots: "${key}"`);
}

function toKey(file: string): string | null {
  const norm = path.resolve(file);
  for (const [prefix, dir] of ROOTS) {
    const root = path.resolve(dir);
    if (norm.startsWith(root + path.sep)) {
      return prefix + path.relative(root, norm).split(path.sep).join("/");
    }
  }
  return null;
}

async function walk(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const out: string[] = [];
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p)));
    else if (e.isFile()) out.push(p);
  }
  return out;
}

export class LocalStore implements BlobStore {
  readonly kind = "local" as const;

  async put(key: string, data: Buffer | Uint8Array | string, _opts?: PutOptions) {
    const file = toPath(key);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, data);
  }

  async get(key: string): Promise<Buffer | null> {
    return readFile(toPath(key)).catch(() => null);
  }

  async getText(key: string): Promise<string | null> {
    return readFile(toPath(key), "utf8").catch(() => null);
  }

  async head(key: string): Promise<BlobInfo | null> {
    const s = await stat(toPath(key)).catch(() => null);
    return s?.isFile() ? { key, size: s.size, modified: s.mtime } : null;
  }

  async exists(key: string): Promise<boolean> {
    return (await this.head(key)) !== null;
  }

  async list(prefix: string): Promise<BlobInfo[]> {
    // The prefix may end mid-name ("runs/x/images/a"), so walk its folder and filter.
    const base = prefix.endsWith("/") ? prefix : prefix.slice(0, prefix.lastIndexOf("/") + 1);
    const files = await walk(toPath(base));
    const out: BlobInfo[] = [];
    for (const f of files) {
      const key = toKey(f);
      if (!key || !key.startsWith(prefix)) continue;
      const s = await stat(f);
      out.push({ key, size: s.size, modified: s.mtime });
    }
    return out.sort((a, b) => a.key.localeCompare(b.key));
  }

  async listDirs(prefix: string): Promise<string[]> {
    const entries = await readdir(toPath(prefix), { withFileTypes: true }).catch(() => []);
    return entries
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
  }

  async copy(from: string, to: string) {
    const dest = toPath(to);
    await mkdir(path.dirname(dest), { recursive: true });
    await copyFile(toPath(from), dest);
  }

  async delete(key: string) {
    await unlink(toPath(key)).catch(() => {});
  }

  async presignGet(): Promise<null> {
    return null;
  }
}
