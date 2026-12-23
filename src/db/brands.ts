import { query, tx } from "./client.ts";

/**
 * Per-client prose: the standing brief (was decks/<stem>.brief.md) and the
 * verdicts file (was feedback/<stem>.md).
 */

export type BrandText = {
  stem: string;
  briefMd: string | null;
  briefUpdatedAt: string | null;
  briefUpdatedBy: string | null;
  feedbackMd: string | null;
  updatedAt: string;
};

export async function getBrand(stem: string): Promise<BrandText | null> {
  const r = await query<{
    stem: string;
    brief_md: string | null;
    brief_updated_at: Date | null;
    brief_updated_by: string | null;
    feedback_md: string | null;
    updated_at: Date;
  }>(`SELECT * FROM brands WHERE stem = $1`, [stem]);
  const x = r.rows[0];
  if (!x) return null;
  return {
    stem: x.stem,
    briefMd: x.brief_md,
    briefUpdatedAt: x.brief_updated_at?.toISOString() ?? null,
    briefUpdatedBy: x.brief_updated_by,
    feedbackMd: x.feedback_md,
    updatedAt: x.updated_at.toISOString(),
  };
}

/** Every stem with a brief, for listing. */
export async function stemsWithBrief(): Promise<string[]> {
  const r = await query<{ stem: string }>(
    `SELECT stem FROM brands WHERE brief_md IS NOT NULL AND brief_md <> '' ORDER BY stem`,
  );
  return r.rows.map((x) => x.stem);
}

/** null or "" clears the brief. */
export async function setBrief(stem: string, text: string | null, by?: string): Promise<void> {
  const value = text && text.trim() ? text : null;
  await query(
    `INSERT INTO brands (stem, brief_md, brief_updated_at, brief_updated_by, updated_at)
     VALUES ($1, $2, now(), $3, now())
     ON CONFLICT (stem) DO UPDATE SET
       brief_md = EXCLUDED.brief_md,
       brief_updated_at = now(),
       brief_updated_by = EXCLUDED.brief_updated_by,
       updated_at = now()`,
    [stem, value, by ?? null],
  );
}

export async function setFeedback(stem: string, text: string | null): Promise<void> {
  await query(
    `INSERT INTO brands (stem, feedback_md, updated_at) VALUES ($1, $2, now())
     ON CONFLICT (stem) DO UPDATE SET feedback_md = EXCLUDED.feedback_md, updated_at = now()`,
    [stem, text],
  );
}

/**
 * Read-modify-write of the feedback prose under a row lock, so two verdicts
 * marked at the same moment both land. fn gets the current text ("" if none)
 * and returns the new text.
 */
export async function updateFeedback(
  stem: string,
  fn: (current: string) => string,
): Promise<string> {
  return tx(async (c) => {
    await c.query(`INSERT INTO brands (stem) VALUES ($1) ON CONFLICT (stem) DO NOTHING`, [stem]);
    const r = await c.query<{ feedback_md: string | null }>(
      `SELECT feedback_md FROM brands WHERE stem = $1 FOR UPDATE`,
      [stem],
    );
    const next = fn(r.rows[0]?.feedback_md ?? "");
    await c.query(`UPDATE brands SET feedback_md = $2, updated_at = now() WHERE stem = $1`, [
      stem,
      next,
    ]);
    return next;
  });
}
