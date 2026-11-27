# Brand fonts

Drop the brand's `.ttf` / `.otf` / `.woff2` files in here and the compose layer
picks them up automatically, matching by family name against
`visual.typography` in the brand brief.

Nothing here is required to run the pipeline. Without the real files, headlines
fall back to an OS font — fine for reviewing layout, wrong for final delivery,
and the ledger line for the render stage says which happened.

Licensed fonts are deliberately not committed: this folder is gitignored apart
from this file.
