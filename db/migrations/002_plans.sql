-- Monthly plans, moved off disk (was plans/<client>/...). PDFs and uploaded
-- library files live in the blob store under plans/<client>/.

-- One row per client of the plans flow. Was the folder itself, plus
-- client.json (name, descriptor, added) and sources.json (sources).
-- name is NULL for a client who only ever had plans imported.
CREATE TABLE IF NOT EXISTS plan_clients (
  key         text PRIMARY KEY,
  name        text,
  descriptor  text NOT NULL DEFAULT '',
  added_at    timestamptz,
  sources     jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Was plans/<client>/<key>.json, with <key>.verdict.json folded in.
-- key is a month (2027-01) or the Monday of an older weekly plan (2026-12-14).
-- pdf_at is when the PDF in the blob store was last written: older than
-- updated_at means the plan was edited since and the PDF is stale.
CREATE TABLE IF NOT EXISTS plans (
  client      text NOT NULL REFERENCES plan_clients(key) ON DELETE CASCADE,
  key         text NOT NULL,
  doc         jsonb NOT NULL,
  verdict     jsonb,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  pdf_at      timestamptz,
  PRIMARY KEY (client, key)
);

-- Was plans/<client>/feedback.jsonl: every verdict, oldest first.
CREATE TABLE IF NOT EXISTS plan_feedback (
  id        bigserial PRIMARY KEY,
  client    text NOT NULL REFERENCES plan_clients(key) ON DELETE CASCADE,
  at        timestamptz NOT NULL,
  plan      text NOT NULL,
  verdict   text NOT NULL CHECK (verdict IN ('approved', 'rejected')),
  reason    text NOT NULL DEFAULT '',
  headline  text NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS plan_feedback_client_idx ON plan_feedback (client, at);

-- Was plans/<client>/rejected/<key>.<stamp>.json: each rejected version as
-- it stood, with the reason it was sent back.
CREATE TABLE IF NOT EXISTS plan_rejections (
  id      bigserial PRIMARY KEY,
  client  text NOT NULL REFERENCES plan_clients(key) ON DELETE CASCADE,
  plan    text NOT NULL,
  at      timestamptz NOT NULL,
  reason  text NOT NULL DEFAULT '',
  doc     jsonb NOT NULL,
  UNIQUE (client, plan, at)
);

-- Was plans/<client>/ledger.jsonl: one row per model call.
CREATE TABLE IF NOT EXISTS plan_ledger (
  id        bigserial PRIMARY KEY,
  client    text NOT NULL REFERENCES plan_clients(key) ON DELETE CASCADE,
  at        timestamptz NOT NULL DEFAULT now(),
  plan      text NOT NULL,
  what      text NOT NULL DEFAULT '',
  model     text NOT NULL DEFAULT '',
  cost_usd  numeric(12, 6) NOT NULL DEFAULT 0,
  tokens    jsonb
);
CREATE INDEX IF NOT EXISTS plan_ledger_client_idx ON plan_ledger (client, plan);

-- Was plans/<client>/<month>.scope.json.
CREATE TABLE IF NOT EXISTS plan_scopes (
  client  text NOT NULL REFERENCES plan_clients(key) ON DELETE CASCADE,
  month   text NOT NULL,
  doc     jsonb NOT NULL,
  PRIMARY KEY (client, month)
);

-- Was plans/skipped.json: clients left out of a month's batch.
CREATE TABLE IF NOT EXISTS plan_skipped (
  month    text PRIMARY KEY,
  clients  text[] NOT NULL
);
