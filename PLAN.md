
### Reports, and the plans flow on Postgres — 2026-12-30
`main` (Aakash, 23 Dec) moved plans to Postgres (`content_planner` schema) and PDFs/uploads to S3, added the Prometrix admin sign-in, and serves the app under `/content_planner`. That was merged from `pdf-plans` before the to-do existed, so this branch merges `main` back in and moves what came after onto the database too: `db/migrations/003_tasks_holds.sql` adds `plan_tasks` (a tick's time and a moved date, per task) and `plan_holds`. The two holds in `plans/holds.json` (Axiona Health, Jaladhaara) were copied in; the to-do had no ticks yet. Every page and API route the to-do and holds added now checks sign-in, and the to-do's links and fetches carry the base path.

The **Reports** tab (`/reports?month=2027-01`) is the internal monthly report, for the team only: per client, tasks done, done of what is due so far, on time vs late (a tick read as its Indian date against the task's due date, moved or not), still overdue, moved, and client-side approvals late; per channel inside each client, with the overdue, done-late and moved tasks listed. Behind and slipping clients come first; clients on hold and without a plan for the month are listed at the end. "Download as spreadsheet" saves one CSV row per client. The numbers are worked out on the page from the plan and `plan_tasks` (src/plans/report.ts), so nothing is stored and nothing calls a model. A client-facing report PDF is for later.

## Reports as a PDF — 2026-12-30

The Reports tab prints as a PDF in the plan PDFs' look (`src/plans/report-pdf.ts`, palette, fonts and
page frame shared from `render.ts`): `/api/reports/<month>`, `?download=1` to save it. Built on every
request from the same numbers as the page (`buildReport` in `src/plans/report-data.ts`), never stored,
since every tick changes it. Internal only: the cover, running header and every footer say so.

- Cover: the month and the as-of date in the navy block; five tiles (tasks done, due so far, on time,
  overdue now, published); every client on one table, worst first, held and planless clients last.
- Then a section per client: status, the numbers in one row, bars by channel, and the overdue, done
  late and moved tasks (14 each, then "+ N more in the to-do"), client-side ones marked.
- Last: "Not in this report", with each held client's reason and each client without a plan.
