# UI review — monthly plans page (2026-12-16)

Ready to ship: yes, after the fixes below (no blocking findings; 6 should-fix, all fixed and re-measured; 2 questions for a person).

## Review record
- Source: http://localhost:3000/ (local `next dev`, branch pdf-plans), app/page.tsx, app/PlansBoard.tsx, app/globals.css
- Tool: Playwright browser (capture.mjs needs Playwright in the repo, not installed); widths 390 and 1280; light theme only
- Criteria: ~/.claude/skills/ui-review/references/criteria.md
- Purpose (assumed): see every client's plan for a month, review it (approve / reject with a reason), and manage each client's scope and sources.
- Lint: the project has no lint script; `npx tsc --noEmit` exit 0.
- Nothing that writes data was clicked. Dialogs were opened and closed without saving.

## Findings (all should-fix, all fixed)
1. **Approve cut off at 390.** button 'Approve' ran past the card's right edge (plans-390-top-after.png before fix). Criterion 12. Fix: action row wraps; Reject/Approve share a full-width row at ≤560 px. Re-measured: 0 controls outside their card.
2. **Faint text below 4.5:1.** `--pl-faint` #8f9ab0 at 2.6–2.8:1 (hint, "/9", CAMPAIGN label, footer "Wk 14–20 DEC", "$0.61"); amber pill 3.96:1; teal status 4.45:1. System-caused (tokens). Fix: --pl-faint #5f6981, --pl-amber #8a560c, --pl-teal #1a6b60. Re-measured: 0 text below threshold at 390.
3. **Small targets.** 54 controls under 24 px (footer links 17 px tall). Fix: links min-height 28 px (36 px on touch). Re-measured: 0 under 24 px.
4. **Focus stays behind dialogs.** Opening Scope/Sources/Add client left focus on the card button; Tab moved through cards behind the overlay. Criterion 13. Fix: `useDialogFocus` moves focus into the dialog, keeps Tab inside, returns focus to the opener on close. Re-measured with real Shift+Tab / Tab presses: focus stays in the dialog; Esc returns it to the opener.
5. **Scope dialog cramped at 390.** Footer note squeezed into an 11-line column; form area ~330 px. Criterion 12. Fix: full-screen dialog at ≤560 px, note above full-width buttons (scope-390-after.png).
6. **Header and month title wrap at 390.** "Monthly plans"/"Image studio" and "January 2027" broke onto two lines. Fix: brand title hidden at ≤560 px, month title one line (re-measured: 1 line), picker on its own row, 40 px arrows.

Also: client descriptor was truncated with "…" (criterion 11, text the team chose); it now wraps.

## Edge cases not shown
Empty month (no plans), writing in progress, failed save, error loading sources, reduced motion, throttled CPU, offline.

## For a person to decide
- favicon.ico returns 404 on every load (code defect, for QA).
- The past-plan link in card footers reads "Wk 14–20 DEC"; it is not obvious it opens the December plan.

Coverage: / at 390 and 1280, light theme; probes: contrast scan, target sizes, card overflow, dialog focus with real key presses, Esc and focus return. Not measured: press latency (Event Timing), reduced motion, throttled CPU, the Reject/Remove inline panels and Add client dialog at 390.
