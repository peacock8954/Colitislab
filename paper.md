---
title: 'ColitisLab: an open, browser-based planner and disease activity scoring tool for DSS and AOM-DSS mouse colitis experiments'
tags:
  - DSS colitis
  - AOM-DSS
  - disease activity index
  - inflammatory bowel disease
  - mouse model
authors:
  - name: Pooja Rani Mina
    orcid: 0000-0003-2471-4967
    affiliation: 1
affiliations:
 - name: "[CONFIRM AFFILIATION BEFORE SUBMISSION]"
   index: 1
date: 24 December 2026
bibliography: paper.bib
---

# Summary

ColitisLab is a free, browser-based application for planning, recording,
analysing, and exporting mouse colitis experiments. It supports the two most
widely used chemically induced models of intestinal inflammation and
colitis-associated cancer: dextran sulfate sodium (DSS) colitis in a single
cycle [@wirtz2017], and azoxymethane–DSS (AOM-DSS) with multiple DSS cycles
separated by water-recovery periods [@okayasu1990; @tanaka2003]. The
interface is deliberately simple — four tabs (Setup, Daily Sheet,
Graphs & Stats, Export) modelled on the spreadsheet workflows researchers
already use — so that daily animal monitoring can be entered once, in one
place, and converted directly into publication-style graphs, statistics, and
files that open in GraphPad Prism. All entries autosave, group graphs show
mean ± SEM with per-day and endpoint significance against the Control group,
and users can choose to display significance as stars, exact p-values, or
both. ColitisLab runs in a web browser without installation, and a
downloadable single-file demo/check version is included in the repository.
[CONFIRM: WEB URL] https://github.com/peacock8954/colitislab (repository to be created by the author)

# Statement of need

DSS and AOM-DSS experiments generate a characteristic, repetitive data
structure: the same mice are weighed and scored daily for weight loss, stool
consistency, and rectal bleeding; these three components are combined into a
disease activity index (DAI) [@cooper1993]; and at harvest, colon length,
colon and spleen weight, histology, and (for AOM-DSS) tumour number and size
are recorded. In practice, most laboratories manage this in ad hoc
spreadsheets and then re-enter or reshape the data by hand for graphing and
statistics in a separate package. This manual transfer is slow and
error-prone: mouse identities, baselines, group assignments, and scoring
rubrics are easily transposed, significance labels are added manually to
figures, and the link between a published star and the raw per-mouse values
behind it is often lost.

Existing general-purpose tools do not address this workflow. Spreadsheet
templates calculate but do not enforce a consistent experiment structure,
humane-endpoint alerts, or reproducible statistics. Commercial graphing
software analyses and plots well but assumes the data have already been
collected and reshaped elsewhere. ColitisLab fills the gap between the
animal facility and the figure: it structures the experiment at setup,
captures daily scores in an Excel-like grid with the DAI calculated
automatically in the same cell, applies transparent statistics with
significance displayed directly on the graphs in the convention used in
published colitis figures, and exports analysis-ready files — including a
native GraphPad Prism (.pzfx) file — so that no parameter is lost between
recording and analysis. It is aimed at mucosal immunology, gastroenterology,
and cancer-biology laboratories, particularly trainees and small groups who
need a correct, publication-ready analysis without programming. Reporting
follows the spirit of the ARRIVE guidelines [@arrive2020]: raw per-mouse
data, exact p-values, n, and test names are exported with every result.

# Features

**Experiment setup.** Two modes only: DSS colitis only (single cycle) and
AOM-DSS colon cancer (multiple DSS cycles with water recovery, AOM dose
calculator, DSS/water day banner, tumour endpoint). Single-sex experiments
with sex-labelled, free-text cage labels; genotype as a free-text field;
editable DSS concentration (%) and duration (days); baseline weighing; mouse
date of birth with age in weeks; randomisation and blinding codes;
humane-endpoint safeguards (alert at 20% body-weight loss, STOP flag at 25%).

**Daily scoring.** Excel-like Daily Sheet: one row per mouse and one column
per day, with the mouse-ID column frozen while scrolling. One-cell daily
scoring: body weight with stool-consistency (0–5) and bleeding (0–5) scores
entered underneath it, and the DAI calculated automatically in the same
cell. The disease activity index is defined as
**DAI = (weight score + blood score + stool score) / 3**, each component
scored 0–5. [CONFIRM: exact weight-loss percentage bands for scores 0–5 and
stool/bleeding descriptors; defaults are editable.] Autosave of every entry
with a visible "Saved" indicator; dead-animal marking and cage notes in
AOM-DSS mode.

**Graphs and statistics.** One mean ± SEM line per group by default for body
weight, weight loss (%), and DAI across days (e.g. Day 0–7), with an option
to show individual mice. Significance is drawn directly on the line graphs:
a star/p-value label for each day, and a large endpoint label beside each
line's final point, in the style of published colitis figures. Endpoint
labels compare every group **against Control only**: stars when the
difference from Control is significant, and **ns** when it is not
significant. A final picture — "every group vs Control" — shows endpoint
weight loss and DAI as mean ± SEM bars with one dot per mouse, a
significance bracket from Control to each other group carrying stars and the
exact p-value, mean ± SEM and n under every group, and a values table. A
user toggle — **Show significance as: Stars / p-value / Both** — switches
endpoint labels, brackets, and downloaded graph files. Star levels:
* p < 0.05, ** p < 0.01, *** p < 0.001, **** p < 0.0001, ns = not
significant. Harvest bar graphs (colon length, colon weight, spleen weight,
histology, tumour count/size, survival) use the same convention.
Statistical methods: Welch's t-test for two groups; one-way ANOVA with
Tukey HSD post-hoc comparisons for three or more groups. Per-day tests on
the time course are exploratory and uncorrected for multiple comparisons;
the tool does not currently implement repeated-measures two-way ANOVA.
Users are advised to confirm final publication analysis in GraphPad Prism
or R.

**Export.** A native GraphPad Prism file (.pzfx, targeting Prism 9/10) with
XY tables (weight, weight loss, DAI by day, per group) and Column tables
(endpoint/harvest parameters) [CONFIRM: opening in the author's own Prism
installation]; a multi-sheet Excel workbook; raw per-mouse CSV for
independent re-analysis; statistics CSV; graphs as PNG and SVG with
significance labels included; and an "Everything" zip combining data,
graphs, and a methods paragraph.

**Demo data and validation.** Built-in demos use sample mice only (no real
animal data). Two purpose-built validation demos test that significance
identification is correct in both directions, with raw per-mouse tables and
CSV downloads for independent re-analysis. **DEMO CHECK — ns vs significant**
(Control / DSS / DSS + Treatment, n = 6, Day 0–7): at Day 7 vs Control, DSS
weight loss 11.33 ± 0.62% **** (p = 8.24e-12) and DAI 3.67 ± 0.17 ****
(p = 2.82e-11); DSS + Treatment weight loss −1.24 ± 0.39% **ns
(p = 0.4386)** and DAI 0.44 ± 0.14 **ns (p = 0.2193)**; Control weight loss
−2.04 ± 0.28%, DAI 0.11 ± 0.07. **DEMO CHECK 2 — reshuffled** (Control /
DSS / Treatment A / Treatment B, n = 6): Day 7 weight loss vs Control — DSS
11.78 ± 0.68% ****, Treatment A 2.54 ± 0.66% *** (p = 0.0004), Treatment B
0.98 ± 0.71% * (p = 0.0197); DAI — DSS 3.61 ± 0.23 ****, Treatment A
1.06 ± 0.16 ** (p = 0.0037), Treatment B 0.44 ± 0.16 **ns (p = 0.510)**.
All endpoint p-values and star/ns verdicts were cross-checked independently
in SciPy [@scipy2020] (one-way ANOVA + Tukey HSD; Dunnett's test vs Control
gave the same verdicts); the application matched SciPy on every verdict.

**Limitations and roadmap.** No colon/histology photograph panel yet (the
next planned feature); no repeated-measures two-way ANOVA; DAI rubric
defaults are editable and should be set to each laboratory's approved
protocol. [CONFIRM: data-storage statement for the released web version.]

# Availability

- Web version: [CONFIRM WEB URL — not yet released]
- Source code: https://github.com/peacock8954/colitislab (repository to be created by the author)
- Archived release / DOI: [CONFIRM ZENODO DOI — not yet minted]
- Downloadable version: single-file demo/check HTML in the repository
  (`standalone/ColitisLab_Demo.html`); full-version download
  [CONFIRM GITHUB RELEASE LINK]
- License: MIT License, Copyright (c) 2026 Pooja Rani Mina.
- Version described: 1.0.0 [CONFIRM RELEASE DATE]

# Acknowledgements

[CONFIRM ACKNOWLEDGEMENTS — colleagues who tested the tool, institutional
support, funding. Do not name individuals without their agreement.]

# References
