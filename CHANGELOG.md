# Changelog

## 1.0.0 — first public release (prepared 24 December 2026, not yet published)

- DSS colitis (single cycle) and AOM-DSS colon cancer (multiple DSS cycles
  with water recovery, AOM dose calculator, tumour endpoint) experiment modes.
- Excel-like Daily Sheet: one row per mouse, one column per day, weight with
  stool and bleeding scores in the same cell, DAI calculated automatically
  (DAI = (weight score + blood score + stool score) / 3, each 0–5, editable
  weight-loss bands), autosave.
- Graphs & Stats: mean ± SEM lines for body weight, weight loss (%) and DAI;
  per-day significance labels; endpoint label beside each line's final point
  comparing every group **against Control only** (stars when significant,
  **ns** when not significant); final "every group vs Control" picture with
  brackets, exact p-values, mean ± SEM, n and a values table; harvest bar
  graphs (colon length/weight, spleen weight, histology, tumour, survival).
- Significance display toggle: **Stars / p-value / Both**
  (* p<0.05, ** p<0.01, *** p<0.001, **** p<0.0001, ns = not significant).
- Statistics: Welch's t-test (2 groups); one-way ANOVA + Tukey HSD (3+ groups).
  Per-day tests are exploratory; repeated-measures two-way ANOVA is not yet
  implemented — confirm final publication analysis in Prism or R.
- Export: GraphPad Prism file (.pzfx, Prism 9/10), Excel (.xlsx), raw CSV,
  statistics CSV, graphs PNG/SVG, "Everything" zip, methods paragraph.
- Built-in sample demos only (no real animal data): DEMO CHECK
  (ns vs significant), DEMO CHECK 2 (reshuffled: partial vs borderline),
  AOM-DSS demo, complete harvest demo. Endpoint stars/ns in both DEMO CHECK
  datasets cross-checked against SciPy (ANOVA + Tukey; Dunnett same verdicts).
- Standalone single-file demo/check HTML (`standalone/ColitisLab_Demo.html`):
  opens in any browser with no installation; sample data, editable endpoint
  values, significance vs Control, CSV download.
