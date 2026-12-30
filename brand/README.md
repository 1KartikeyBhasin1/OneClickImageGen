# brand/

Per-client art assets. **Everything in this folder except this file is
gitignored** — it holds client logos, approved creatives and look references,
which is the same class of material as `decks/` and `runs/` and is not ours to
publish. The convention is documented here so it survives a fresh clone; the
files themselves are copied in by hand.

## Layout

```
brand/
  look.png              a shared house look reference, used when a client has none
  <stem>/               one folder per deck stem, e.g. decks/konkan.txt -> brand/konkan/
    logo.png            the brand mark, composited top-left in code
    logo-light.png      a light-ink version, used when the mark lands on a dark ground
    look.<ext>          this client's own creative, shown to the creative director
```

`<stem>` is the deck filename without its extension. `decks/jaladhaara.pdf`
resolves to `brand/jaladhaara/`.

## Rules the code enforces

- **A logo resolves only from `brand/<stem>/`, never from the root.** Putting
  one client's mark on another client's frame is not a mistake worth risking
  for the convenience of a default.
- **A look reference tries `brand/<stem>/look.<ext>` first, then falls back to
  `brand/look.<ext>`.** A shared look is a starting register; a client's own
  work outranks it.
- **A missing file is not an error.** With no logo the frame carries the close
  line alone and the run says so. Dropping the mark in later and re-running
  `--recompose <run-id>` places it on frames already paid for, free.

## What a look reference means

Nothing, by itself. The *reason* a client's creative is being shown — "this is
what they already have, go elsewhere" or "this is what they approved, match the
register" — is set in `decks/<stem>.brief.md`, not in code, because the two
reasons are opposite. With no brief speaking to it, it is treated as already
made.
