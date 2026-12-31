-- The to-do list and holds, moved off disk.

-- Was plans/<client>/<month>.tasks.json: what has happened to a task the
-- plan implies. The tasks themselves are worked out from the plan each time
-- (src/plans/tasks.ts); a row exists only once someone ticks or moves one.
-- done_at is when it was ticked: the reports compare it with the due date.
-- due is a moved date; NULL means the date the plan gives.
CREATE TABLE IF NOT EXISTS plan_tasks (
  client      text NOT NULL REFERENCES plan_clients(key) ON DELETE CASCADE,
  month       text NOT NULL,
  task_id     text NOT NULL,
  done_at     timestamptz,
  due         date,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (client, month, task_id)
);

-- Was plans/holds.json: a client who has not paid, so nothing is written for
-- them and their tasks are off the to-do until they are resumed.
CREATE TABLE IF NOT EXISTS plan_holds (
  client  text PRIMARY KEY REFERENCES plan_clients(key) ON DELETE CASCADE,
  since   date NOT NULL DEFAULT CURRENT_DATE,
  reason  text NOT NULL DEFAULT ''
);
