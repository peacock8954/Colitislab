# Data Plan

No external data sources for experiment data: the artifact is populated by user input and its own actions.

External format reference (2026-12-24 edit): the GraphPad Prism .pzfx export structure (PrismXMLVersion 5.00, GraphPadPrismFile/TableSequence/Table/XColumn/YColumn/Subcolumn, XY and OneWay/Column tables) was checked against:
- https://www.graphpad.com/support/faq/what-to-do-when-prism-wont-open-a-prism-file/
- https://rdrr.io/cran/pzfx/src/R/write_pzfx.R

GraphPad's FAQ states Prism 10 opens earlier .pzfx files in compatibility mode; the Export tab states Prism 9/10 compatibility on that basis.
