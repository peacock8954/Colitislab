/* GraphPad Prism (.pzfx) writer.
 *
 * .pzfx is Prism's XML data-table format (PrismXMLVersion 5.00): Prism 5–9
 * save it natively and Prism 10 opens it in compatibility mode. The file
 * carries data tables only — XY tables (X = Days, one Y column per group,
 * one subcolumn per mouse/replicate) and Column tables (one column per
 * group, one value per mouse) — so it opens directly in GraphPad Prism
 * ready to graph and analyse. Structure follows real .pzfx files:
 * GraphPadPrismFile > Created + InfoSequence/Info + TableSequence + Table.
 */

export interface PzfxXyTable {
  title: string;
  xTitle: string;
  xValues: number[];
  /** One entry per group; subcolumns = one mouse each, values by X row. */
  groups: { title: string; subcolumns: (number | null)[][] }[];
  decimals?: number;
}

export interface PzfxColumnTable {
  title: string;
  groups: { title: string; values: (number | null)[] }[];
  decimals?: number;
}

export interface PzfxProject {
  title: string;
  notes: string;
  constants: { name: string; value: string }[];
  xyTables: PzfxXyTable[];
  columnTables: PzfxColumnTable[];
}

const esc = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const cell = (value: number | null): string =>
  value === null || !Number.isFinite(value) ? "<d/>" : `<d>${value}</d>`;

const subcolumn = (values: (number | null)[]): string =>
  `<Subcolumn>${values.map(cell).join("")}</Subcolumn>`;

function xyTableXml(table: PzfxXyTable, id: string): string {
  const replicates = Math.max(1, ...table.groups.map((g) => g.subcolumns.length));
  const decimals = table.decimals ?? 3;
  const yColumns = table.groups
    .map((group) => {
      const subs = [...group.subcolumns];
      while (subs.length < replicates)
        subs.push(table.xValues.map(() => null));
      return (
        `<YColumn Width="110" Decimals="${decimals}" Subcolumns="${replicates}">` +
        `<Title>${esc(group.title)}</Title>` +
        subs.map(subcolumn).join("") +
        `</YColumn>`
      );
    })
    .join("");
  return (
    `<Table ID="${id}" XFormat="numbers" YFormat="replicates" Replicates="${replicates}" TableType="XY" EVFormat="AsteriskAfterNumber">` +
    `<Title>${esc(table.title)}</Title>` +
    `<XColumn Width="81" Subcolumns="1" Decimals="0">` +
    `<Title>${esc(table.xTitle)}</Title>` +
    subcolumn(table.xValues) +
    `</XColumn>` +
    yColumns +
    `</Table>`
  );
}

function columnTableXml(table: PzfxColumnTable, id: string): string {
  const decimals = table.decimals ?? 3;
  const yColumns = table.groups
    .map(
      (group) =>
        `<YColumn Width="110" Decimals="${decimals}" Subcolumns="1">` +
        `<Title>${esc(group.title)}</Title>` +
        subcolumn(group.values) +
        `</YColumn>`,
    )
    .join("");
  return (
    `<Table ID="${id}" XFormat="none" TableType="OneWay" EVFormat="AsteriskAfterNumber">` +
    `<Title>${esc(table.title)}</Title>` +
    yColumns +
    `</Table>`
  );
}

export function buildPzfx(project: PzfxProject, createdAt: Date = new Date()): string {
  const tables = [
    ...project.xyTables.map((table, i) => ({
      id: `Table${i}`,
      xml: xyTableXml(table, `Table${i}`),
    })),
    ...project.columnTables.map((table, i) => {
      const id = `Table${project.xyTables.length + i}`;
      return { id, xml: columnTableXml(table, id) };
    }),
  ];
  const dateTime = createdAt.toISOString().replace(/\.\d{3}Z$/, "+00:00");
  const constants = project.constants
    .map(
      (c) =>
        `<Constant><Name>${esc(c.name)}</Name><Value>${esc(c.value)}</Value></Constant>`,
    )
    .join("");
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<GraphPadPrismFile PrismXMLVersion="5.00">` +
    `<Created><OriginalVersion CreatedByProgram="ColitisLab" CreatedByVersion="1.0" Login="" DateTime="${dateTime}"></OriginalVersion></Created>` +
    `<InfoSequence><Ref ID="Info0" Selected="1"/></InfoSequence>` +
    `<Info ID="Info0"><Title>${esc(project.title)}</Title><Notes>${esc(project.notes)}</Notes>${constants}</Info>` +
    `<TableSequence>${tables
      .map((t, i) => `<Ref ID="${t.id}"${i === 0 ? ' Selected="1"' : ""}/>`)
      .join("")}</TableSequence>` +
    tables.map((t) => t.xml).join("") +
    `</GraphPadPrismFile>`
  );
}
