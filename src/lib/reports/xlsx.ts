
/**
 * Reports as Excel files (SPEC §12).
 *
 * A CSV of a report throws away everything that made it readable: the
 * headings, the indentation that shows which account sits under which, the
 * line between a section and its total. People were opening them in Excel and
 * rebuilding the report by hand. So every report export is a real workbook —
 * the figures are numbers Excel can add up, and the shape is the shape that
 * was on the screen.
 *
 * Deliberately plain: one sheet, no formulas, no colour beyond a grey header.
 * The file is something to read, print and paste from, not an application.
 */

export type ColumnKind = "text" | "money" | "number" | "date";

export type ColumnSpec = {
  label: string;
  /** Characters wide, roughly. Defaults by kind. */
  width?: number;
  align?: "left" | "right" | "center";
  kind?: ColumnKind;
};

export type RowStyle =
  /** An ordinary line. */
  | "body"
  /** A section or party heading. */
  | "group"
  /** The total of a group: bold, ruled above. */
  | "subtotal"
  /** The total of the report: bold, ruled above and below. */
  | "total"
  /** A line of explanation under the table. */
  | "note";

export type SheetRow = {
  cells: (string | number | Date | null | undefined)[];
  style?: RowStyle;
  /** How deep to indent the first cell — an account tree's depth. */
  indent?: number;
};

export type ReportSheet = {
  /** The tab's name. Excel refuses some characters and anything over 31. */
  name: string;
  /** The company, in the first line, as on screen. */
  title: string;
  /** The report, the date it is run for, the currency. */
  subtitles: string[];
  columns: ColumnSpec[];
  rows: SheetRow[];
  /** Wide reports print better on their side. */
  landscape?: boolean;
  /** Which column the indentation belongs to — the one carrying the name,
   * which is not always the first. 1-based. */
  indentColumn?: number;
};

const MONEY_FORMAT = "#,##0.00;(#,##0.00)";
const NUMBER_FORMAT = "#,##0.##";
const DATE_FORMAT = "mm/dd/yyyy";
const DEFAULT_WIDTH: Record<ColumnKind, number> = {
  text: 28,
  money: 16,
  number: 12,
  date: 12,
};

/** Excel's rules for a tab name, applied quietly rather than by throwing. */
function tabName(name: string): string {
  return name.replace(/[\\/?*[\]:]/g, " ").slice(0, 31) || "Report";
}

export async function reportWorkbook(sheet: ReportSheet): Promise<Buffer> {
  // Loaded when a file is actually asked for: it is a large library, and
  // every report page would otherwise pay for it on every render.
  const { default: Excel } = await import("exceljs");
  const workbook = new Excel.Workbook();
  workbook.creator = "GAMIBOOK";
  workbook.created = new Date();

  const worksheet = workbook.addWorksheet(tabName(sheet.name), {
    pageSetup: {
      orientation: sheet.landscape ? "landscape" : "portrait",
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      margins: { left: 0.5, right: 0.5, top: 0.6, bottom: 0.6, header: 0.3, footer: 0.3 },
    },
  });

  const width = sheet.columns.length;
  worksheet.columns = sheet.columns.map((column) => ({
    width: column.width ?? DEFAULT_WIDTH[column.kind ?? "text"],
  }));

  // ---- The heading block, the same words the page carries ---------------
  const heading = (text: string, bold: boolean, size: number, grey = false) => {
    const row = worksheet.addRow([text]);
    row.font = { bold, size, color: grey ? { argb: "FF64748B" } : undefined };
    if (width > 1) worksheet.mergeCells(row.number, 1, row.number, width);
    return row;
  };
  heading(sheet.title, true, 14);
  for (const subtitle of sheet.subtitles) heading(subtitle, false, 11, true);
  worksheet.addRow([]);

  // ---- The column headings ---------------------------------------------
  const header = worksheet.addRow(sheet.columns.map((column) => column.label));
  header.font = { bold: true };
  header.eachCell((cell, index) => {
    cell.alignment = { horizontal: alignOf(sheet.columns[index - 1]), vertical: "middle" };
    cell.border = { bottom: { style: "thin", color: { argb: "FFCBD5E1" } } };
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FFF1F5F9" },
    };
  });
  // The headings stay put when a long report is scrolled.
  worksheet.views = [{ state: "frozen", ySplit: header.number }];

  // ---- The report itself ------------------------------------------------
  for (const line of sheet.rows) {
    const row = worksheet.addRow(line.cells.map((cell) => cell ?? null));
    const style = line.style ?? "body";

    row.eachCell({ includeEmpty: true }, (cell, index) => {
      const column = sheet.columns[index - 1];
      if (!column) return;
      const kind = column.kind ?? "text";
      if (kind === "money") cell.numFmt = MONEY_FORMAT;
      else if (kind === "number") cell.numFmt = NUMBER_FORMAT;
      else if (kind === "date") cell.numFmt = DATE_FORMAT;
      cell.alignment = {
        horizontal: alignOf(column),
        // Only the name column is indented, so a sub-account sits under its
        // parent the way it does on screen.
        indent: index === (sheet.indentColumn ?? 1) ? (line.indent ?? 0) : undefined,
        vertical: "middle",
      };
    });

    if (style === "group") row.font = { bold: true };
    if (style === "note") row.font = { italic: true, color: { argb: "FF64748B" } };
    if (style === "subtotal" || style === "total") {
      row.font = { bold: true };
      row.eachCell({ includeEmpty: true }, (cell) => {
        cell.border = {
          ...cell.border,
          top: { style: "thin", color: { argb: "FF94A3B8" } },
          ...(style === "total"
            ? { bottom: { style: "double", color: { argb: "FF94A3B8" } } }
            : {}),
        };
      });
    }
  }

  const bytes = await workbook.xlsx.writeBuffer();
  return Buffer.from(bytes);
}

function alignOf(column: ColumnSpec | undefined): "left" | "right" | "center" {
  if (!column) return "left";
  if (column.align) return column.align;
  return column.kind === "money" || column.kind === "number" ? "right" : "left";
}

export const XLSX_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** A report as a file the browser downloads. */
export async function xlsxResponse(sheet: ReportSheet, filename: string): Promise<Response> {
  const body = await reportWorkbook(sheet);
  return new Response(new Uint8Array(body), {
    headers: {
      "content-type": XLSX_CONTENT_TYPE,
      "content-disposition": `attachment; filename="${filename}"`,
    },
  });
}

/** A number for the sheet, or null where there is nothing to show. */
export function cellNumber(value: { toFixed(places: number): string } | null | undefined) {
  return value === null || value === undefined ? null : Number(value.toFixed(2));
}
