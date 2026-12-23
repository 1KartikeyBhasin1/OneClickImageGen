-- Runs in DB_SCHEMA (search_path is set by the migration runner).

-- One row per run. phase/stem/started_at/updated_at are copied out of the
-- "status" checkpoint on every write so listing runs is one indexed query.
CREATE TABLE IF NOT EXISTS runs (
  id          text PRIMARY KEY,
  stem        text NOT NULL,
  phase       text,
  created_by  text,
  started_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS runs_started_idx ON runs (started_at DESC);
CREATE INDEX IF NOT EXISTS runs_stem_idx ON runs (stem);

-- Named JSON checkpoints: "status", "lite-campaign", and whatever the legacy
-- stages save. Was runs/<id>/<name>.json.
CREATE TABLE IF NOT EXISTS run_checkpoints (
  run_id      text NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  name        text NOT NULL,
  data        jsonb NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, name)
);

-- Was runs/<id>/ledger.jsonl.
CREATE TABLE IF NOT EXISTS ledger (
  id        bigserial PRIMARY KEY,
  run_id    text NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  at        timestamptz NOT NULL DEFAULT now(),
  stage     text NOT NULL,
  kind      text NOT NULL CHECK (kind IN ('claude', 'image', 'note')),
  model     text NOT NULL DEFAULT '',
  cost_usd  numeric(12, 6) NOT NULL DEFAULT 0,
  detail    text NOT NULL DEFAULT '',
  tokens    jsonb
);
CREATE INDEX IF NOT EXISTS ledger_run_idx ON ledger (run_id, kind);

-- Was runs/<id>/tweaks.jsonl. entry is the TweakRecord as written today.
CREATE TABLE IF NOT EXISTS tweaks (
  id      bigserial PRIMARY KEY,
  run_id  text NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  slug    text NOT NULL,
  entry   jsonb NOT NULL,
  at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tweaks_run_idx ON tweaks (run_id, id);

-- Per client: standing brief (was decks/<stem>.brief.md) and verdicts
-- (was feedback/<stem>.md). Both stay prose, read verbatim into prompts.
CREATE TABLE IF NOT EXISTS brands (
  stem              text PRIMARY KEY,
  brief_md          text,
  brief_updated_at  timestamptz,
  brief_updated_by  text,
  feedback_md       text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
