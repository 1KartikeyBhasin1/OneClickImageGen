import { env } from "../env.ts";

/**
 * Where content bytes live: S3 in any real server, the old folders on disk for
 * CLI and offline work (STORAGE_DRIVER=local). Keys come from keys.ts.
 */

export type BlobInfo = { key: string; size: number; modified: Date };

export type PutOptions = {
  contentType?: string;
  cacheControl?: string;
};

export type PresignOptions = {
  /** Seconds; defaults to S3_URL_TTL_SECONDS. */
  ttl?: number;
  /** Sets Content-Disposition: attachment; filename=... on the response. */
  downloadAs?: string;
  contentType?: string;
};

export interface BlobStore {
  readonly kind: "s3" | "local";
  put(key: string, data: Buffer | Uint8Array | string, opts?: PutOptions): Promise<void>;
  /** null when the object does not exist. */
  get(key: string): Promise<Buffer | null>;
  getText(key: string): Promise<string | null>;
  head(key: string): Promise<BlobInfo | null>;
  exists(key: string): Promise<boolean>;
  /** Every object under prefix, recursively, sorted by key. */
  list(prefix: string): Promise<BlobInfo[]>;
  /** Immediate child "folder" names under prefix (prefix must end in "/"). */
  listDirs(prefix: string): Promise<string[]>;
  copy(from: string, to: string): Promise<void>;
  /** No error when missing. */
  delete(key: string): Promise<void>;
  /**
   * A short-lived URL the browser can fetch directly. null for the local
   * driver: the caller then streams get() itself.
   */
  presignGet(key: string, opts?: PresignOptions): Promise<string | null>;
}

type Holder = { __ocgBlob?: BlobStore };
const g = globalThis as Holder;

export async function blobStore(): Promise<BlobStore> {
  if (g.__ocgBlob) return g.__ocgBlob;
  const e = env();
  const store =
    e.STORAGE_DRIVER === "s3"
      ? new (await import("./s3.ts")).S3Store()
      : new (await import("./local.ts")).LocalStore();
  g.__ocgBlob = store;
  return store;
}
