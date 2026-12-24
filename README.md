# ColitisLab

**A free, browser-based planner and disease activity scoring tool for DSS and
AOM-DSS mouse colitis experiments.**

Created by **Pooja Rani Mina, PhD** (ORCID: 0000-0003-2471-4967)
Affiliation: [CONFIRM AFFILIATION BEFORE RELEASE]
Source code: https://github.com/peacock8954/colitislab
Web version: [ADD PUBLIC URL AFTER DEPLOYMENT]
Archived release / DOI: [ADD ZENODO DOI AFTER FIRST RELEASE]

ColitisLab takes a colitis experiment from setup to figure in one place:
plan the experiment, randomise and blind the groups, score disease activity
cage-side on a phone, and leave with publication-style graphs, statistics and
files that open directly in GraphPad Prism. The interface is deliberately
simple — four tabs (Setup, Daily Sheet, Graphs & Stats, Export) modelled on
the spreadsheet workflows researchers already use.

![Screenshot: add Graphs & Stats screenshot of DEMO CHECK 2 before release](docs/screenshot.png)

## Quick start (2 minutes, sample data)

1. Open ColitisLab and tap **▶ Open Demo — ns vs significant check**
   (or **Demo Check 2 — reshuffled**). These are designed sample data, not
   real mice.
2. **Daily Sheet** — one row per mouse, one column per day. Each cell holds
   body weight with stool-consistency (0–5) and bleeding (0–5) scores under
   it; the disease activity index is calculated automatically in the same
   cell: **DAI = (weight score + blood score + stool score) / 3**.
   Everything autosaves — there is no Save button to forget.
3. **Graphs & Stats** — mean ± SEM lines for body weight, weight loss (%)
   and DAI (Day 0–7), with a significance label for each day and a large
   endpoint label beside each line's final point. Endpoint labels compare
   every group **against Control only**: stars when the difference from
   Control is significant, **ns** when it is not. The final picture
   ("every group vs Control") shows endpoint bars with one dot per mouse,
   significance brackets, exact p-values, mean ± SEM, n, and a values table.
4. Use the **Show significance as: Stars / p-value / Both** toggle to choose
   how significance is labelled on graphs and in downloaded graph files.
5. **Export** — download the **Prism file (.pzfx, Prism 9/10)** first, or
   Excel (.xlsx), raw CSV, statistics CSV, graphs (PNG/SVG), or one
   "Everything" zip.

## What it does

- **Two modes:** DSS colitis only (single cycle) and AOM-DSS colon cancer
  (multiple DSS cycles with water recovery, AOM dose calculator, DSS/water
  day banner, tumour count/size endpoint, survival).
- **Setup:** groups with randomisation and blinding codes, free-text cage
  labels and genotype, sex, mouse date of birth with age in weeks, editable
  DSS % and duration, baseline weighing, humane-endpoint alerts
  (alert at 20% weight loss, STOP flag at 25%).
- **Daily scoring:** Excel-like grid with frozen mouse-ID column, one-cell
  weight + stool + blood entry, automatic DAI, autosave with a visible
  "Saved" indicator, dead-animal marking, cage notes.
- **Graphs & statistics:** mean ± SEM group lines (individual mice optional),
  per-day and endpoint significance vs Control (stars / p-value / Both),
  harvest bar graphs (colon length, colon weight, spleen weight, histology,
  tumour count/size, survival) with individual-mouse dots and brackets.
- **Export:** native GraphPad Prism .pzfx (XY tables by day + Column tables
  for endpoint parameters), multi-sheet Excel, raw per-mouse CSV for
  independent re-analysis, statistics CSV, PNG/SVG graphs, methods paragraph.

## Statistics — methods and limits (read before publishing)

- Two groups: Welch's t-test. Three or more groups: one-way ANOVA with
  Tukey HSD post-hoc comparisons. Star levels: * p<0.05, ** p<0.01,
  *** p<0.001, **** p<0.0001; **ns** = not significant (p ≥ 0.05).
- Endpoint labels and the final picture compare each group against Control.
- Per-day tests on the time course are exploratory and uncorrected for
  multiple comparisons. ColitisLab does **not** yet implement
  repeated-measures two-way ANOVA, and Mann-Whitney is a labelled normal
  approximation. Confirm your final publication analysis in GraphPad Prism
  or R, and always report exact p, n, mean ± SEM and the test name.
- Validation: the built-in DEMO CHECK and DEMO CHECK 2 sample datasets were
  designed so that significant and non-significant verdicts vs Control are
  both exercised; all endpoint stars/ns verdicts were cross-checked
  independently in SciPy (ANOVA + Tukey HSD; Dunnett's test vs Control gave
  the same verdicts) and matched on every group.
- DAI rubric defaults (weight-loss % bands for scores 0–5, stool/bleeding
  descriptors, histology scale) are editable — set them to your laboratory's
  approved protocol before use. [CONFIRM RUBRIC WORDING BEFORE RELEASE]

## Try it without installing anything

- **Standalone demo/check file:** download
  `standalone/ColitisLab_Demo.html` and open it in any browser. It is a
  single self-contained file with the DEMO CHECK sample data: edit the
  endpoint values, see weight-loss and DAI graphs with significance vs
  Control (stars / p-value / Both), and download the raw CSV. Data you type
  stay in that file/browser session; nothing is uploaded.
- **Full application:** [ADD PUBLIC WEB URL AFTER DEPLOYMENT]

## Source code and running it

This repository contains the full ColitisLab source as released:
`client/` (React + TypeScript interface, statistics, .pzfx/.xlsx writers),
`server/` (typed server actions + database schema), `drizzle/` (SQL
migrations), `standalone/` (single-file demo), `paper.md` (JOSS paper).

The hosted application runs on a server-actions + SQLite runtime
(`@hatch/space-sdk`); it does not deploy to a static host such as Vercel
as-is. A standalone public web build (browser-only, data saved in the
user's own browser) is the planned deployment target — see
`RELEASE_GUIDE.md`. The standalone demo HTML above already runs anywhere.

## Data and privacy

Built-in demos use sample mice only — no real animal data are included in
this repository. [CONFIRM DATA-STORAGE STATEMENT FOR THE RELEASED WEB
VERSION: where user data are stored, and that experiment data are not shared
with third parties.] Always follow your approved animal protocol —
ColitisLab flags humane-endpoint thresholds; it does not replace veterinary
or ethics oversight.

## How to cite

Please cite the archived release (see `CITATION.cff`):

> Mina, P. R. (2026). *ColitisLab: a browser-based planner and disease
> activity scoring tool for DSS and AOM-DSS mouse colitis experiments*
> (Version 1.0.0) [Software]. Zenodo. [ADD DOI AFTER FIRST RELEASE]

## License

MIT License — see [LICENSE](LICENSE). Copyright (c) 2026 Pooja Rani Mina.

## Roadmap

- Colon/histology photograph panel beside the graphs (panel c of a typical
  colitis figure).
- Repeated-measures two-way ANOVA for the full time course; Dunnett's test
  vs Control as a named option.
- Standalone public web build with browser-local storage.
